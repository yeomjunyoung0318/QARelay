// PR 50에서 Chrome이 실제로 내려받은 보고서를 같은 주소의 다음 보고서와 대조한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { observeApi, reportScreen, visibleOriginal } from './ci-handoff-screen.mjs';
import { command, roundMs } from './local-product.mjs';
import { boardPath, closeSource, navigate, openSource, publish, save } from './pr-target-state.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const decode = data => new TextDecoder('utf-8', { fatal: true }).decode(data);
const compact = text => text.replace(/\s+/gu, ' ').trim();
const utcLabel = stamp => stamp.replace('T', ' ').replace(/Z$/, ' UTC');
const reviewLabel = { reviewable: '검토 가능', on_hold: '검토 보류' };

async function shownReport(page, api, pr, pairs, review, reviewedAt) {
  const screen = await reportScreen(page);
  const { value: detail, headers } = await api(boardPath + '/handoff');
  const { report, checks } = detail;
  const basis = Object.entries(headers).find(([name]) => name.toLowerCase() === 'qa-reviewed-at')?.[1];
  assert.equal(basis, reviewedAt);
  assert.deepEqual([report.prNumber, report.headSha, report.reviewState, report.scope, report.unverified],
    [pr.number, pr.headSha, review, pr.requiredChecks, []]);
  assert.deepEqual(checks, pairs.map(({ source }) => ({ checkId: source.checkId, required: true,
    status: source.status, reason: 'observed', attempt: source.attempt, evidenceId: source.id,
    sourceUrl: '/api/evidence/' + source.id })));
  assert.deepEqual(report.evidence, checks.map(row => ({ id: row.evidenceId, sourceUrl: row.sourceUrl })));
  assert.deepEqual([screen.facts['대상 PR'], screen.facts['결과 기준 SHA'], screen.facts['검토 상태'],
    screen.facts['판정 기준 시각'], screen.facts['생성 시각'], screen.reviewedAt],
  ['#' + pr.number, pr.headSha, reviewLabel[review], utcLabel(basis), utcLabel(report.generatedAt), basis]);
  assert.deepEqual([screen.facts['검사 범위'], screen.facts['미확인 검사']],
    [report.scope.join(', '), '없음']);
  assert.deepEqual([report.summaryMode, screen.mode, compact(screen.summary)], ['demo', '데모 요약', compact(report.summary.summary)]);
  assert.deepEqual(screen.sources.map(link => link.id), report.evidence.map(item => item.id));
  assert.deepEqual(screen.citations.map(link => link.id), report.summary.evidenceIds);
  return { detail, reviewedAt: basis, screen, url: await page.evaluate(() => location.href) };
}

export async function readCompletedDownload(folder) {
  for (const end = performance.now() + 8000; performance.now() < end;) {
    const items = await readdir(folder, { withFileTypes: true });
    if (items.length && items.every(item => item.isFile() && !item.name.endsWith('.crdownload') && !item.name.startsWith('.'))) {
      assert.equal(items.length, 1, '한 번의 저장으로 내려받은 파일 수');
      const path = join(folder, items[0].name);
      const bytes = await readFile(path);
      if (bytes.length) return { path, bytes };
    }
    await pause(25);
  }
  throw new Error('Chrome 다운로드가 8초 안에 완료되지 않았습니다.');
}

function checkSavedText(text, { detail, reviewedAt, screen }) {
  const { report, checks } = detail;
  const normalized = compact(text);
  for (const value of [report.headSha, screen.facts['검토 상태'], screen.mode, ...report.scope,
    ...report.summary.summary.split('\n'), ...report.summary.nextSteps, ...report.summary.unresolved,
    ...report.summary.evidenceIds]) {
    assert.ok(normalized.includes(compact(value)), '저장 파일에서 찾지 못한 내용 ' + value);
  }
  assert.match(text, /PR\s*[:#]?\s*#?50\b/i);
  for (const [label, stamp] of [[/판정\s*기준\s*(시각|시간)|reviewedAt/i, reviewedAt],
    [/생성\s*(시각|시간)|generatedAt/i, report.generatedAt]]) {
    const match = label.exec(text);
    assert.ok(match, '파일의 시각 항목 ' + label);
    const field = text.slice(match.index, match.index + match[0].length + 64);
    assert.ok(field.includes(stamp) || field.includes(utcLabel(stamp)), '파일의 UTC 시각 ' + stamp);
  }
  assert.match(text, /검사\s*범위/);
  assert.match(text, /미확인[^\n]{0,20}[\s:·-]*(?:없|0)/);
  assert.match(text, /미해결/);
  if (!report.summary.unresolved.length) assert.match(text, /미해결[^\n]{0,20}[\s:·-]*(?:없|0)/);
  assert.match(text, /다음\s*단계/);
  assert.match(text, /인용/);
  for (const row of checks) {
    const tokens = [row.checkId, row.required ? '필수' : '선택', row.status === 'passed' ? '통과' : '실패',
      row.evidenceId, row.sourceUrl];
    const line = text.split(/\r?\n/).find(line => tokens.every(token => line.includes(token)));
    assert.ok(line, '저장한 개별 검사 ' + row.checkId);
    assert.match(line, new RegExp('(?:시도|회차|attempt)\\s*[:#=]?\\s*' + row.attempt + '\\b|\\b' + row.attempt + '\\s*(?:회|차)', 'i'));
  }
}

export async function downloadAReport(browser, stack, pr, first, url, output, compareEnter) {
  const page = browser.page;
  const folder = join(stack.dir, 'downloads');
  await mkdir(folder);
  assert.deepEqual(await readdir(folder), []);
  const api = await observeApi(page, stack.origin.frontend);
  const observer = await browser.observeDownloads(folder);
  const transfers = [];
  observer.events.on('Browser.downloadWillBegin', ({ guid, suggestedFilename, url }) => {
    transfers.push({ event: 'downloadWillBegin', guid, suggestedFilename, scheme: new URL(url).protocol });
  });
  observer.events.on('Browser.downloadProgress', ({ guid, state, receivedBytes }) => {
    if (state !== 'inProgress') transfers.push({ event: 'downloadProgress', guid, state, receivedBytes });
  });
  const requests = [];
  const onRequest = ({ request }) => {
    const target = new URL(request.url);
    if (target.pathname.startsWith('/api/')) requests.push({ method: request.method, path: target.pathname + target.search });
  };
  page.events.on('Network.requestWillBeSent', onRequest);
  try {
    await navigate(page, url);
    const shown = await shownReport(page, api, pr, [first], 'reviewable', first.event.observedAt);
    assert.equal(shown.url, url);
    assert.ok(requests.some(item => item.path === boardPath + '/handoff?include=checks'));
    await save(join(output, 'a-response.json'), shown);
    const tabs = await page.tabTo('#save-report');
    const focus = await page.evaluate(() => ({ name: document.activeElement.innerText, tag: document.activeElement.tagName }));
    assert.deepEqual(focus, { name: '보고서 저장', tag: 'BUTTON' });
    await page.evaluate(() => {
      const events = [];
      window.qaSaveInputEvents = events;
      for (const type of ['keydown', 'keypress', 'click', 'keyup']) {
        document.activeElement.addEventListener(type, event => events.push({ type, key: event.key,
          trusted: event.isTrusted, ms: event.timeStamp }), { capture: true, passive: true });
      }
    });
    await page.capture(join(output, 'windows-pr50-a-save.png'));
    let rawKeyDown;
    if (compareEnter) {
      const previous = requests.length;
      await page.key('Enter');
      await pause(500);
      rawKeyDown = { input: 'rawKeyDown and keyUp', windowAfterKeyUpMs: 500,
        dom: await page.evaluate(() => window.qaSaveInputEvents), transfers: [...transfers],
        files: await readdir(folder), automatic: requests.slice(previous) };
      await save(join(output, 'raw-enter.json'), rawKeyDown);
      assert.deepEqual(rawKeyDown.dom.map(e => e.type), ['keydown', 'keyup']);
      assert.deepEqual([rawKeyDown.transfers, rawKeyDown.files, rawKeyDown.automatic], [[], [], []]);
    }
    const initialRequests = requests.length;
    const started = performance.now();
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' });
    await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
    const { path, bytes } = await readCompletedDownload(folder);
    const hash = digest(bytes);
    const completedMs = roundMs(performance.now() - started);
    const name = basename(path);
    await copyFile(path, join(output, name), constants.COPYFILE_EXCL);
    // 다운로드 완료 뒤에도 저장에 뒤따른 비동기 API 요청을 한 번 더 관찰한다.
    await pause(1000);
    const automatic = requests.slice(initialRequests);
    const dom = (await page.evaluate(() => window.qaSaveInputEvents)).slice(rawKeyDown?.dom.length ?? 0);
    const observed = { url, keyboard: { ...focus, tabs, activation: 'Enter', input: 'keyDown with CR and keyUp', dom },
      transfers, completedMs,
      requestWindowMs: roundMs(performance.now() - started), beforeSaveRequests: requests.slice(0, initialRequests),
      automatic, file: name, fileCount: (await readdir(folder)).length, bytes: bytes.length, initialSha256: hash };
    await save(join(output, 'download.json'), observed);
    assert.deepEqual(dom.map(item => item.type), ['keydown', 'keypress', 'click', 'keyup']);
    assert.ok(dom.every(item => item.trusted));
    assert.deepEqual(transfers.map(item => item.event), ['downloadWillBegin', 'downloadProgress']);
    assert.deepEqual([transfers[0].suggestedFilename, transfers[1].guid, transfers[1].state, transfers[1].receivedBytes],
      [name, transfers[0].guid, 'completed', bytes.length]);
    assert.equal(observed.fileCount, 1);
    assert.deepEqual(automatic, [], '저장 조작이 시작한 API 요청');
    assert.match(name, /(?:^|[^0-9])50(?:[^0-9]|$)/);
    assert.ok(name.toLowerCase().includes(pr.headSha.slice(0, 7)), '파일 이름의 대상 SHA');
    const text = decode(bytes);
    checkSavedText(text, shown);
    assert.ok(!text.includes(first.source.message), '파일에 원본 본문이 들어 있습니다.');
    assert.equal(digest(await readFile(join(output, name))), hash);
    return { path, hash, url, shown, api, observed };
  } finally {
    page.events.off('Network.requestWillBeSent', onRequest);
    observer.socket.close();
  }
}

export async function visitCurrentReport(page, stack, pr, cases, downloaded, output) {
  const accepted = [];
  for (const item of [cases.bFirst, cases.bSecond, cases.bRerun]) accepted.push(await publish(stack, item));
  await navigate(page, downloaded.url);
  const latest = [cases.bFirst, cases.bRerun];
  const shown = await shownReport(page, downloaded.api, pr, latest, 'on_hold', cases.bRerun.event.observedAt);
  assert.equal(shown.url, downloaded.url);
  const board = await stack.request(boardPath, 'Board');
  assert.deepEqual(board.history, [cases.a, cases.bFirst, cases.bSecond, cases.bRerun].map(item => item.event));
  assert.deepEqual(board.checks, shown.detail.checks);
  await save(join(output, 'b-response.json'), shown);
  await page.capture(join(output, 'windows-pr50-b-current.png'));
  const sources = [];
  for (const { source } of latest) {
    sources.push(await openSource(page, downloaded.api, '#view tbody a[data-evidence-id="' + source.id + '"]', source));
    await closeSource(page);
  }
  const bytes = await readFile(downloaded.path);
  assert.equal(digest(bytes), downloaded.hash);
  const text = decode(bytes);
  checkSavedText(text, downloaded.shown);
  const excluded = [pr.headSha, 'unit-tests', reviewLabel.on_hold, ...latest.map(item => item.source.id), cases.bSecond.source.id];
  for (const token of excluded) assert.ok(!text.includes(token), 'A 파일에 B 값이 있습니다 ' + token);
  const [path] = text.match(/\/api\/evidence\/[a-z0-9_-]+/ig) ?? [];
  assert.equal(path, downloaded.shown.detail.report.evidence[0].sourceUrl);
  await navigate(page, stack.origin.frontend + path);
  const raw = await visibleOriginal(page, path);
  assert.deepEqual(raw.value, cases.a.source);
  return { url: shown.url, sha: pr.headSha, review: shown.detail.report.reviewState, history: board.history.length,
    checkedSources: sources, receipts: accepted, aFileSha256AfterSwitch: digest(bytes), absentBValues: excluded,
    aSourceFromDownloadedPath: raw };
}

export async function readSavedReportOffline(downloaded) {
  const bytes = await readFile(downloaded.path);
  assert.equal(digest(bytes), downloaded.hash);
  const base64 = command('pwsh', ['-NoProfile', '-NonInteractive', '-CommandWithArgs',
    '$text = Get-Content -LiteralPath $args[0] -Raw -Encoding utf8; [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))',
    downloaded.path]);
  const text = Buffer.from(base64, 'base64').toString('utf8');
  assert.equal(text, decode(bytes));
  checkSavedText(text, downloaded.shown);
  return { reader: 'Windows PowerShell 7 Get-Content -Raw -Encoding utf8', file: basename(downloaded.path),
    bytes: bytes.length, sha256AfterShutdown: digest(bytes), pr: downloaded.shown.detail.report.prNumber,
    sha: downloaded.shown.detail.report.headSha, evidence: downloaded.shown.detail.report.evidence };
}
