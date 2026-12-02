import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LocalProduct, within } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { checkOverviewFixture, readFixtureRounds } from './fixture-backend.mjs';
import { testCheckCitations } from './report-check-citations.mjs';
import { testCheckStatusStatements } from './report-check-status.mjs';
import { focusUnresolvedCitation, inspectDemoSummaryWidths, openFocusedCitation } from './report-inline-citations.mjs';
import { assertSummaryDownload, testReviewStatements } from './report-summary-files.mjs';
import { testReportTargetStatements } from './report-target-statement.mjs';

const { initial, initialReport, after, afterReport } = await readFixtureRounds();
const other = JSON.parse(await readFile(new URL('../../contracts/examples/handoff-with-checks.json', import.meta.url), 'utf8'));
const boardPath = '/api/prs/42';
const checksPath = boardPath + '?include=checks';
const reportPath = boardPath + '/handoff?include=checks';
const initialRequests = ['GET /api/prs', 'GET ' + reportPath];

function firstReport() {
  const board = structuredClone(after), report = structuredClone(afterReport);
  report.generatedAt = '2026-01-12T10:12:34.567Z';
  const missing = board.checks.find(row => row.checkId === 'browser-compat');
  board.history = board.history.filter(event => event.evidenceId !== missing.evidenceId);
  report.evidence = report.evidence.filter(source => source.id !== missing.evidenceId);
  Object.assign(missing, { reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null });
  return { board, report, header: board.reviewedAt };
}

function secondReport() {
  const { report, checks } = structuredClone(other);
  report.prNumber = 42;
  report.generatedAt = '2026-01-12T11:03:00Z';
  const pr = { ...after.pr, headSha: report.headSha, requiredChecks: checks.filter(row => row.required).map(row => row.checkId) };
  const board = { schemaVersion: 1, pr, checks, history: [], reviewState: report.reviewState, reviewedAt: '2026-01-12T11:02:00Z' };
  return { board, report, header: board.reviewedAt };
}

async function completedFile(directory, previousNames) {
  for (const end = performance.now() + 7000; performance.now() < end;) {
    const names = (await readdir(directory)).filter(name => name.endsWith('.txt') && !previousNames.includes(name));
    if (names.length) {
      assert.equal(names.length, 1);
      const path = join(directory, names[0]);
      const bytes = await readFile(path);
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      assert.ok(text.endsWith('\r\n'));
      assert.doesNotMatch(text.replaceAll('\r\n', ''), /[\r\n]/);
      return { name: names[0], path, bytes, text, hash: createHash('sha256').update(bytes).digest('hex') };
    }
    await delay(25);
  }
  throw new Error('Chrome의 텍스트 파일 다운로드 완료 시간 초과');
}

test('Windows Chrome에서 화면에 표시한 인수인계 보고서 저장', async t => {
  const workRoot = fileURLToPath(new URL('../.qa-relay/', import.meta.url));
  await mkdir(workRoot, { recursive: true });
  const root = await realpath(workRoot);
  const scratch = await mkdtemp(join(root, 'report-file-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  let fixture;
  const requests = [], browserRequests = [];
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    let value, status = 200;
    if (req.method === 'GET' && req.url === '/api/prs') value = { schemaVersion: 1, prs: [fixture.board.pr] };
    else if (req.method === 'GET' && req.url === checksPath) value = checkOverviewFixture(fixture.board);
    else if (req.method === 'GET' && req.url === boardPath) value = fixture.board;
    else if (req.method === 'GET' && req.url === reportPath) {
      if (fixture.gate) {
        const gate = fixture.gate;
        gate.started.resolve();
        await gate.release.promise;
      }
      if (fixture.header) res.setHeader('QA-Reviewed-At', fixture.header);
      value = fixture.plain ? fixture.report : { schemaVersion: 1, report: fixture.report, checks: fixture.board.checks };
    } else if (req.method === 'GET' && fixture.submission && req.url === '/api/evidence/' + fixture.submission.id) {
      status = fixture.submissionStatus ?? 200;
      value = status === 200 ? fixture.submission : { schemaVersion: 1, error: '합성 원본을 읽을 수 없습니다.' };
    } else if (req.method === 'POST' && req.url === '/api/demo/prs/42/rerun?include=checks') value = checkOverviewFixture(fixture.board);
    else { status = 404; value = { schemaVersion: 1, error: '합성 경로 없음' }; }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  });
  t.after(async () => {
    try { await browser.close(); }
    finally {
      try {
        if (upstream.listening) {
          const stopped = once(upstream, 'close');
          upstream.close();
          upstream.closeAllConnections();
          await stopped;
        }
        await stack.close();
      } finally {
        const owned = await realpath(scratch);
        assert.equal(dirname(owned).toLowerCase(), root.toLowerCase());
        assert.ok(basename(owned).startsWith('report-file-'));
        await rm(owned, { recursive: true, maxRetries: 4, retryDelay: 100 });
      }
    }
  });
  await stack.prepare();
  upstream.listen(stack.ports.backend, '127.0.0.1');
  await once(upstream, 'listening');
  await stack.start('frontend');
  const environment = await browser.open();
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  const page = browser.page;
  const url = stack.origin.frontend + '/?pr=42&view=handoff';
  await page.send('Network.enable');
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const target = new URL(request.url);
    if (target.origin === stack.origin.frontend && target.pathname.startsWith('/api/')) {
      browserRequests.push(request.method + ' ' + target.pathname + target.search);
    }
  });

  async function visit(state, ready = '#save-report', reload = false) {
    fixture = state;
    const previousLoad = reload ? await page.evaluate(() => performance.timeOrigin) : null;
    if (!reload) {
      await page.send('Page.navigate', { url: 'about:blank' });
      await page.waitFor(() => location.href === 'about:blank');
    }
    requests.length = browserRequests.length = 0;
    if (reload) await page.send('Page.reload', { ignoreCache: true });
    else await page.send('Page.navigate', { url });
    await page.waitFor((selector, previous) => performance.timeOrigin !== previous && !!document.querySelector(selector), ready, previousLoad);
  }
  async function downloadDirectory() {
    const directory = await mkdtemp(join(scratch, 'downloads-'));
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });
    return directory;
  }
  async function enterOnButton() {
    // 네이티브 버튼에서 Enter가 click으로 이어지도록 Windows의 문자 입력까지 보낸다.
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' });
    await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
  }
  async function save(directory, key) {
    const names = await readdir(directory);
    const browserCount = browserRequests.length, received = requests.length;
    await page.tabTo('#save-report');
    if (key === 'Enter') await enterOnButton();
    else if (key) await page.key(key);
    else await page.click('#save-report');
    const file = await completedFile(directory, names);
    assert.deepEqual(browserRequests.slice(browserCount), []);
    assert.deepEqual(requests.slice(received), []);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'save-report');
    return file;
  }

  await t.test('320px 키보드 저장과 같은 주소의 다음 SHA 다운로드 뒤 이전 파일 바이트 보존', async () => {
    const a = firstReport(), b = secondReport();
    await page.viewport(320, 800);
    const directory = await downloadDirectory();
    await visit(a);
    assert.deepEqual(requests, initialRequests);
    const fields = await page.evaluate(() => [...document.querySelectorAll('#view dt')].map(term =>
      term.innerText + ' ' + term.nextElementSibling.textContent));
    await page.tabTo('#save-report');
    assert.deepEqual(await page.evaluate(() => [document.activeElement.tagName, document.activeElement.innerText,
      document.activeElement.matches(':focus-visible'), innerWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth]),
    ['BUTTON', '보고서 저장', true, 320, 0]);
    const capture = process.env.QA_REPORT_FILE_CAPTURE_DIR;
    if (capture) {
      await mkdir(capture, { recursive: true });
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('#view').scrollIntoView({ block: 'start', behavior: 'instant' });
        window.scrollBy({ top: -16, behavior: 'instant' });
      });
      await page.capture(join(capture, 'report-save-320.png'));
    }
    fixture = b;
    const savedA = await save(directory, 'Enter');
    assert.equal(savedA.name, 'qa-relay-pr-42-' + a.report.headSha + '-20260112T101000Z.txt');
    for (const field of fields) assert.ok(savedA.text.split('\r\n').includes(field), field);
    for (const value of [
      '판정 기준 시각 2026-01-12 10:10:00 UTC', '생성 시각 2026-01-12 10:12:34.567 UTC', '검토 상태 검토 가능',
      'checkout-flow · 필수 · 통과 · 2차 · ev-checkout-pass (/api/evidence/ev-checkout-pass)',
      'browser-compat · 선택 · 미실행 · 대상 SHA의 검사 이벤트 없음 · 시도 없음 · 원본 없음',
      '데모 요약\r\n' + a.report.summary.summary, '미해결 항목\r\n- ' + a.report.summary.unresolved[0],
      '다음 단계\r\n- ' + a.report.summary.nextSteps[0], '인용 근거\r\n- ev-checkout-pass (/api/evidence/ev-checkout-pass)',
    ]) assert.ok(savedA.text.includes(value), value);
    for (const { id, sourceUrl } of a.report.evidence) assert.ok(savedA.text.includes(id + ' (' + sourceUrl + ')'));
    if (capture) await copyFile(savedA.path, join(capture, savedA.name));

    await page.send('Page.reload');
    await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha && !!document.querySelector('#save-report'), b.report.headSha);
    assert.equal(await page.evaluate(() => location.href), url);
    const savedB = await save(directory, 'Space');
    assert.equal(savedB.name, 'qa-relay-pr-42-' + b.report.headSha + '-20260112T110200Z.txt');
    assert.ok(savedB.text.includes('판정 기준 시각 2026-01-12 11:02:00 UTC') && savedB.text.includes('생성 시각 2026-01-12 11:03:00 UTC'));
    assert.ok(savedB.text.includes('검토 상태 검토 보류') && savedB.text.includes('미확인 검사 없음'));
    assert.ok(savedB.text.includes('checkout-flow · 필수 · 실패 · 1차 · ev-1bd52 (/api/evidence/ev-1bd52)'));
    assert.ok(savedB.text.includes('report-format · 선택 · 실패 · 1차 · ev-c8513 (/api/evidence/ev-c8513)'));
    assert.ok(savedB.text.includes('요약 미제공'));
    assert.doesNotMatch(savedB.text, /데모 요약|ev-checkout-pass/);
    assert.ok(!savedA.text.includes(b.report.headSha) && !savedB.text.includes(a.report.headSha));
    const rereadA = await readFile(savedA.path);
    assert.deepEqual(rereadA, savedA.bytes);
    assert.equal(createHash('sha256').update(rereadA).digest('hex'), savedA.hash);
    assert.notEqual(savedA.hash, savedB.hash);
    assert.deepEqual(requests, [...initialRequests, ...initialRequests]);
    t.diagnostic('같은 주소의 A ' + savedA.bytes.length + 'B SHA-256 ' + savedA.hash + ', B ' + savedB.bytes.length + 'B SHA-256 ' + savedB.hash);
  });

  for (const header of [true, false]) {
    await t.test('일반 보고서의 검사별 상세 미제공과 원본 목록 보관, UTC 헤더 ' + (header ? '있음' : '없음'), async () => {
      const state = firstReport();
      state.plain = true;
      state.report.summary.summary = '인계 메모 <재확인>\n다음 회차에서 결과를 읽는다.';
      if (!header) state.header = null;
      await visit(state);
      assert.deepEqual(requests, header ? initialRequests : [...initialRequests, 'GET ' + boardPath]);
      const file = await save(await downloadDirectory());
      assert.ok(file.text.includes('검사별 상세 미제공\r\n\r\n원본 근거'));
      assert.doesNotMatch(file.text, / · 필수 · | · 선택 · /);
      for (const { id, sourceUrl } of state.report.evidence) assert.ok(file.text.includes('- ' + id + ' (' + sourceUrl + ')'));
      assert.ok(file.text.includes('데모 요약') && file.text.includes('판정 기준 시각 2026-01-12 10:10:00 UTC'));
      assert.ok(file.text.includes('인계 메모 <재확인>\r\n다음 회차에서 결과를 읽는다.'));
    });
  }

  await t.test('확인하지 못한 원본 경로와 입력 밖의 요약 인용은 보관 대상에서 제외', async () => {
    const state = firstReport();
    state.plain = true;
    state.report.evidence[0].sourceUrl = 'https://example.invalid/unverified';
    state.report.summary.evidenceIds.push('ev-unlisted');
    await visit(state);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('요약 미제공') &&
      !document.querySelector('#view a[data-evidence-id="ev-unit"]')));
    const file = await save(await downloadDirectory(), 'Enter');
    assert.ok(file.text.includes('요약 미제공') && file.text.includes('- 원본 없음'));
    assert.doesNotMatch(file.text, /example\.invalid|ev-unlisted|데모 요약|\/api\/evidence\/ev-unit/);
    assert.deepEqual(requests, initialRequests);
  });

  await t.test('제출 당시 통과 원본을 읽고 돌아와도 보류 보고서와 저장 파일의 인용은 동일', async () => {
    const state = firstReport();
    const row = state.board.checks.find(check => check.checkId === 'checkout-flow');
    const { evidenceId, eventId, ...observation } = state.board.history.find(event => event.evidenceId === row.evidenceId);
    state.submission = { ...observation, id: evidenceId, kind: 'workflow_result', executed: true, message: '상위 작업의 통과 기록' };
    Object.assign(row, { status: 'unknown', reason: 'not_check_result', evidenceId: null, sourceUrl: null });
    state.report.reviewState = state.board.reviewState = 'on_hold';
    state.report.evidence = state.report.evidence.filter(source => source.id !== evidenceId);
    state.report.unverified.push(row.checkId);
    Object.assign(state.report.summary, { summary: '단위 검사가 통과했다 [ev-unit].', unresolved: ['결제 결과 미확인'],
      nextSteps: ['결제 검사의 제출 시도 확인'], evidenceIds: ['ev-unit'] });
    await visit(state);
    await page.click('#view tbody a[href*="view=history"]');
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    const onHistory = [...initialRequests, 'GET /api/prs', 'GET ' + boardPath];
    assert.deepEqual(requests, onHistory);
    await page.key('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.evidenceId), evidenceId);
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('dialog[open] .evidence-message')?.textContent === '상위 작업의 통과 기록');
    await page.key('Escape');
    await page.evaluate(() => history.back());
    await page.waitFor(() => !!document.querySelector('#save-report'));
    assert.deepEqual(await page.evaluate(() => {
      const [, summary] = document.querySelectorAll('#view section');
      return [...summary.querySelectorAll('a[data-evidence-id]')].map(a => a.dataset.evidenceId);
    }), ['ev-unit', 'ev-unit']);
    assert.equal(await page.evaluate(() => document.querySelector('#review-state').textContent), '검토 보류');
    const file = await save(await downloadDirectory(), 'Space');
    assert.ok(file.text.includes('checkout-flow · 필수 · 미확인 · 상위 작업의 결과만 확인됨 · 2차 · 유효한 원본 없음'));
    assert.ok(file.text.includes('검토 상태 검토 보류') && file.text.includes('인용 근거\r\n- ev-unit (/api/evidence/ev-unit)'));
    assert.ok(!file.text.includes(evidenceId) && !file.text.includes(eventId) && !file.text.includes('view=history'));
    assert.deepEqual(requests, [...onHistory, 'GET /api/evidence/' + evidenceId, ...initialRequests]);
  });

  await t.test('PR 42 보드·상세 보고서·다운로드의 원본 확인 불가 사유와 제출 원본 재조회', async () => {
    const state = firstReport();
    const row = state.board.checks.find(check => check.checkId === 'unit-tests');
    const { evidenceId } = row;
    Object.assign(row, { status: 'unknown', reason: 'evidence_missing', evidenceId: null, sourceUrl: null });
    state.report.reviewState = state.board.reviewState = 'on_hold';
    state.report.evidence = state.report.evidence.filter(source => source.id !== evidenceId);
    state.report.unverified.push(row.checkId);
    state.submission = JSON.parse(await readFile(new URL('../../contracts/examples/evidence/ev-unit.json', import.meta.url), 'utf8'));
    state.submissionStatus = 503;
    await page.viewport(390, 844);
    await visit(state);
    const historyLink = '#view a[aria-label="unit-tests 1차 제출 이력 보기"]';
    const readRow = selector => {
      const tr = document.querySelector(selector)?.closest('tr');
      return tr && [document.querySelector('#review-state').textContent, tr.querySelector('.badge').textContent,
        tr.cells[1].lastElementChild.textContent, tr.querySelectorAll('a[data-evidence-id]').length];
    };
    const expected = ['검토 보류', '미확인', '현재 원본 확인 불가', 0];
    assert.deepEqual(await page.evaluate(readRow, historyLink), expected);
    const capture = process.env.QA_SOURCE_RETRY_CAPTURE_DIR;
    if (capture) {
      await mkdir(capture, { recursive: true });
      await page.evaluate(s => document.querySelector(s).closest('tr').scrollIntoView({ block: 'center', behavior: 'instant' }), historyLink);
      await page.capture(join(capture, 'source-unavailable-report-390.png'));
    }
    const file = await save(await downloadDirectory(), 'Space');
    assert.ok(file.text.includes('unit-tests · 필수 · 미확인 · 현재 원본 확인 불가 · 1차 · 유효한 원본 없음'));
    assert.doesNotMatch(file.text, /원본 소실|ev-unit/);
    if (capture) await copyFile(file.path, join(capture, file.name));
    await page.click('#checks-nav');
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '대상 커밋의 검사');
    assert.deepEqual(await page.evaluate(readRow, historyLink), expected);
    await page.click(historyLink);
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    const throughHistory = [...initialRequests, 'GET /api/prs', 'GET ' + checksPath, 'GET /api/prs', 'GET ' + boardPath];
    assert.deepEqual(requests, throughHistory);
    await page.key('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.evidenceId), evidenceId);
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('dialog[open] #evidence-body')?.innerText.includes('HTTP 503'));
    state.submissionStatus = 200;
    await page.tabTo('#evidence-body button');
    await page.key('Space');
    await page.waitFor(message => document.querySelector('dialog[open] .evidence-message')?.textContent === message, state.submission.message);
    assert.equal(await page.evaluate(() => document.querySelector('#review-state').textContent), '검토 보류');
    assert.deepEqual(requests, [...throughHistory, ...Array(2).fill('GET /api/evidence/' + evidenceId)]);
  });

  await t.test('보고서를 다시 읽는 중과 검증 실패에서 저장 해제, 복구 후에는 새 보고서만 저장', async () => {
    const state = firstReport();
    const directory = await downloadDirectory();
    await visit(state);
    await page.evaluate(() => { window.previousSave = document.querySelector('#save-report'); });
    state.report.headSha = 'f'.repeat(40);
    const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    state.gate = gate;
    try {
      await page.click('#rerun');
      await within(gate.started.promise, 5000, '새 보고서 요청 대기');
      assert.ok(await page.evaluate(() => !document.querySelector('#save-report') && !window.previousSave.isConnected &&
        document.querySelector('#view').innerText.includes('보고서를 불러오는 중')));
      await page.evaluate(() => window.previousSave.click());
    } finally { gate.release.resolve(); }
    await page.waitFor(() => document.querySelector('#view')?.innerText.includes('보고서 조회 실패'));
    assert.ok(await page.evaluate(() => !document.querySelector('#save-report') && document.querySelector('#review-state').innerText === '판정 미확인'));
    assert.deepEqual(await readdir(directory), []);
    assert.deepEqual(requests, [...initialRequests, 'GET ' + checksPath, 'POST /api/demo/prs/42/rerun?include=checks', 'GET ' + reportPath]);
    fixture = firstReport();
    fixture.header = '2026-01-12T10:13:00Z';
    fixture.report.generatedAt = '2026-01-12T10:14:00Z';
    await page.tabTo('#view button');
    await enterOnButton();
    await page.waitFor(() => !!document.querySelector('#save-report'));
    const recovered = await save(directory, 'Enter');
    assert.ok(recovered.text.includes('판정 기준 시각 2026-01-12 10:13:00 UTC') && recovered.text.includes('생성 시각 2026-01-12 10:14:00 UTC'));
    await page.click('#checks-nav');
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '대상 커밋의 검사');
    assert.equal(await page.evaluate(() => document.querySelector('#save-report')), null);
    assert.deepEqual(await readdir(directory), [recovered.name]);
  });

  await t.test('새 대상 SHA를 확인하면 이전 보고서의 저장 버튼 해제', async () => {
    const directory = await downloadDirectory();
    await visit(firstReport());
    await page.evaluate(() => { window.previousSave = document.querySelector('#save-report'); });
    fixture = secondReport();
    await page.click('#rerun');
    await page.waitFor(() => document.querySelector('#rerun-feedback')?.innerText.includes('대상 커밋이 변경'));
    assert.ok(await page.evaluate(() => !document.querySelector('#save-report') && !window.previousSave.isConnected));
    await page.evaluate(() => window.previousSave.click());
    assert.deepEqual(await readdir(directory), []);
    assert.deepEqual(requests, [...initialRequests, 'GET ' + checksPath]);
  });

  await t.test('대조할 수 없는 시각의 보고서는 파일 저장 불가', async () => {
    for (const state of [{ ...firstReport(), header: null }, { ...firstReport(), plain: true }]) {
      if (state.plain) state.report.generatedAt = '미확인';
      await visit(state, '#view button');
      assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('보고서 조회 실패') &&
        !document.querySelector('#save-report')));
      assert.deepEqual(requests, initialRequests);
    }
  });

  const demo = JSON.parse(await readFile(new URL('fixtures/pr42-demo-summary.json', import.meta.url), 'utf8'));
  const source = JSON.parse(await readFile(new URL('../../contracts/examples/evidence/ev-checkout-blocked.json', import.meta.url), 'utf8'));
  const linesCapture = process.env.QA_SUMMARY_LINES_CAPTURE_DIR;
  await t.test('1440px와 390px 요약 본문 다섯 줄, 표준 줄 인용의 초점과 실제 다운로드', async () => {
    const report = { ...initialReport, summary: demo };
    await visit({ board: initial, report, header: initial.reviewedAt, submission: source });
    const citation = '#view h3 + p a[data-evidence-id="ev-checkout-blocked"]';
    await page.tabTo(citation);
    const layouts = await inspectDemoSummaryWidths(page, report, linesCapture);
    assert.deepEqual(requests, initialRequests);
    assert.deepEqual(browserRequests, initialRequests);
    await openFocusedCitation(page, citation, report, source);
    const afterOpen = [...initialRequests, 'GET /api/evidence/' + source.id];
    assert.deepEqual(requests, afterOpen);
    assert.deepEqual(browserRequests, afterOpen);
    const file = await save(await downloadDirectory(), 'Space');
    const savedBody = file.text.split('\r\n데모 요약\r\n')[1].split('\r\n\r\n미해결 항목\r\n')[0];
    assert.deepEqual(savedBody.split('\r\n'), demo.summary.split('\n'));
    if (linesCapture) await copyFile(file.path, join(linesCapture, file.name));
    t.diagnostic('PR 42 요약 ' + JSON.stringify(layouts) + ' · 다운로드 ' + file.bytes.length + 'B SHA-256 ' + file.hash);
  });
  await t.test('320px 미해결 여섯 행의 인용에서 결제 원본 한 건 열고 같은 링크로 복귀·저장', async () => {
    const report = { ...initialReport, summary: demo };
    const capture = process.env.QA_INLINE_CITATIONS_CAPTURE_DIR;
    await page.viewport(320, 800);
    await visit({ board: initial, report, header: initial.reviewedAt, submission: source });
    const citation = await focusUnresolvedCitation(page, source.id, capture);
    assert.deepEqual(requests, initialRequests);
    assert.deepEqual(browserRequests, initialRequests);
    await openFocusedCitation(page, citation, report, source);
    const afterOpen = [...initialRequests, 'GET /api/evidence/' + source.id];
    assert.deepEqual(requests, afterOpen);
    assert.deepEqual(browserRequests, afterOpen);
    const file = await save(await downloadDirectory(), 'Space');
    assert.ok(file.text.includes('미해결 항목\r\n' + demo.unresolved.map(text => '- ' + text).join('\r\n')));
    t.diagnostic('PR 42 데모 보고서 ' + file.bytes.length + 'B SHA-256 ' + file.hash);
    if (capture) await copyFile(file.path, join(capture, file.name));
  });

  const priorId = 'ev-previous-checkout';
  const oldLine = `이전 회차 결제 기록 [${priorId}]`;
  const staleNext = { ...demo, nextSteps: [...demo.nextSteps, oldLine] };
  const multiline = { ...demo,
    summary: '백엔드 판정 · 검토 보류\r\n\r\n필수 검사 unit-tests · 통과 [ev-unit]\n결제 원본 [ev-checkout-blocked]',
    unresolved: ['필수 검사 checkout-flow · 환경 차단 [ev-checkout-blocked]\n\n다음 회차에 확인한다.', '한 줄 미해결 항목'],
    nextSteps: ['먼저 [ev-unit]\r\n\r\n이어서 [ev-checkout-blocked]\n', '한 줄 인계 메모'] };
  const cases = [
    ['기본 데모 응답', demo, true],
    ['본문과 목록 항목 내부의 LF·CRLF와 빈 줄', multiline, true],
    ['대괄호 인용 없는 구형 문장', initialReport.summary, true],
    ['같은 ID의 반복 인용', { ...demo, nextSteps: ['시도 확인 [ev-unit], 원본 확인 [ev-unit]'] }, true],
    ['한 문장에 원본 두 개와 일반 텍스트', { ...demo, nextSteps: [
      '<em>로컬 메모</em> https://example.invalid/guide · [ev-unit]과 [ev-report]를 확인한다.',
    ] }, true],
    ['명시적 요약 미제공', null, false],
    ['요약 본문에만 이전 ID', { ...demo, summary: demo.summary + '\n' + oldLine }, false],
    ['미해결 항목에만 이전 ID', { ...demo, unresolved: [...demo.unresolved, oldLine] }, false],
    ['다음 단계에만 이전 ID', staleNext, false],
    ['현재 원본을 인용하고 선언에서 누락', { ...demo, evidenceIds: demo.evidenceIds.filter(id => id !== 'ev-unit') }, false],
    ['선언과 본문에 모두 현재 보고서 밖 ID', { ...staleNext, evidenceIds: [...demo.evidenceIds, priorId] }, false],
    ['선언한 ID와 공백이 다른 인용', { ...demo, nextSteps: ['원본 확인 [ ev-unit ]'] }, false],
  ];

  async function checkSummaryFile(summary, available, { plain, board = initial, template = initialReport, header = board.reviewedAt, submission, reload = false }) {
    const report = { ...template, summaryMode: summary ? 'demo' : 'unavailable', summary };
    await visit({ board, report, plain, header, submission }, '#save-report', reload);
    const file = await save(await downloadDirectory(), 'Space');
    const screen = await assertSummaryDownload(page, file, { board, report, plain, available });
    const expected = header ? initialRequests : [...initialRequests, 'GET ' + boardPath];
    assert.deepEqual(requests, expected);
    assert.deepEqual(browserRequests, expected);
    return { screen, file };
  }

  for (const plain of [false, true]) {
    for (const [name, summary, available] of cases) {
      await t.test(`${plain ? '일반' : '상세'} 보고서와 파일의 인용 대조 · ${name}`, async () => {
        const { file } = await checkSummaryFile(summary, available, { plain });
        if (linesCapture && !plain && summary === multiline) {
          const dir = join(linesCapture, 'multiline');
          await mkdir(dir, { recursive: true });
          await copyFile(file.path, join(dir, file.name));
        }
        const output = process.env.QA_CITATIONS_CAPTURE_DIR;
        if (!plain && summary === staleNext && output) {
          await mkdir(output, { recursive: true });
          await copyFile(file.path, join(output, file.name));
          await page.viewport(1440, 1180);
          await page.evaluate(async () => {
            await document.fonts.ready;
            document.querySelector('#view').scrollIntoView({ block: 'start', behavior: 'instant' });
            window.scrollBy({ top: -16, behavior: 'instant' });
          });
          await page.capture(join(output, 'summary-unavailable.png'));
        }
      });
    }
  }
  await t.test('UTC 헤더 없는 일반 보고서와 파일의 인용 대조', () => checkSummaryFile(staleNext, false, { plain: true, header: null }));
  await testReviewStatements(t, page, checkSummaryFile, [
    { board: initial, template: initialReport }, { board: after, template: afterReport },
  ]);
  await testCheckCitations(t, page, checkSummaryFile, { demo, board: initial, report: initialReport });
  await testCheckStatusStatements(t, checkSummaryFile, initial);
  await testReportTargetStatements(t, checkSummaryFile, { board: initial, page, source, requests, browserRequests });
});
