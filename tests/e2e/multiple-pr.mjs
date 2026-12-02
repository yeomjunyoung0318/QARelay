import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, exportProduct, loadJson, LocalProduct, roundMs } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';
import { submitDemoRerun } from './rerun-control.mjs';
import { readRerunContract, rerunRequest } from './rerun-response-contract.mjs';
import { inspectViewSwitch } from './pr-view-switch.mjs';
import { inspectFilterLink, inspectFilterReset } from './check-filter-link.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  target: { type: 'string' }, output: { type: 'string' }, 'switch-view': { type: 'string' },
  'filter-link': { type: 'string' }, 'filter-reset': { type: 'string' },
  'required-count': { type: 'boolean', default: false },
} });
const labels = { passed: '통과', failed: '실패', skipped: '건너뜀', not_run: '미실행',
  environment_blocked: '환경 차단', pending: '진행 중', unknown: '미확인' };
const reviewLabel = { on_hold: '검토 보류', reviewable: '검토 가능' };
const boardPath = number => '/api/prs/' + number;
const byEvent = (a, b) => a.eventId.localeCompare(b.eventId);
const selected = number => document.querySelector('#pr-number')?.innerText === 'PR #' + number
  && document.querySelector('tbody tr') && document.querySelector('#pr-select').value === String(number);

async function start(stack, multiple) {
  await stack.prepare();
  delete stack.env.QA_ADDITIONAL_DEMOS_DIR;
  delete stack.env.QA_OTLP_DIR;
  if (multiple) stack.env.QA_ADDITIONAL_DEMOS_DIR = join(stack.run.source, 'contracts/examples/additional-pr');
  stack.env.QA_AI_ENABLED = '1';
  const pids = {};
  for (const name of ['ai', 'backend', 'frontend']) pids[name] = await stack.start(name);
  return { ports: stack.ports, pids };
}

async function inspectPr(stack, page, demo, reran, review, capture) {
  const { number, headSha, requiredChecks } = demo.pr;
  const events = reran ? [...demo.initialEvents, ...demo.rerunEvents] : demo.initialEvents;
  const current = new Map(events.filter(e => e.headSha === headSha).map(e => [e.checkId, e]));
  const board = await stack.request(boardPath(number), 'Board');
  assert.deepEqual(board.pr, demo.pr);
  assert.equal(board.reviewState, review);
  assert.deepEqual([...board.history].sort(byEvent), [...events].sort(byEvent));
  assert.deepEqual(board.checks.map(row => row.checkId).sort(), [...current.keys()].sort());

  await page.waitFor(number => document.querySelector('#pr-number')?.innerText === 'PR #' + number
    && document.querySelector('#checks-nav')?.getAttribute('href') === '/?pr=' + number, number);
  if (!await page.evaluate(() => document.querySelector('#checks-nav').matches('[aria-current="page"]'))) {
    await page.click('#checks-nav');
  }
  await page.waitFor(number => document.querySelector('#pr-select')?.value === String(number)
    && document.querySelector('#view table[aria-label="현재 검사 결과"] tbody tr'), number);
  const screen = await page.evaluate(() => ({
    sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
    title: document.querySelector('#pr-title').innerText,
    rows: Object.fromEntries([...document.querySelectorAll('tbody tr')].map(row => [
      row.cells[0].firstElementChild.textContent, [row.cells[0].lastElementChild.textContent,
        row.cells[1].querySelector('.badge').innerText, row.cells[2].innerText, row.cells[3].querySelector('a').dataset.evidenceId],
    ])),
  }));
  assert.deepEqual([screen.sha, screen.review, screen.title], [headSha, reviewLabel[review], demo.pr.title]);
  const expectedRows = {};
  for (const row of board.checks) {
    const e = current.get(row.checkId);
    assert.ok(e);
    const required = requiredChecks.includes(e.checkId);
    assert.deepEqual([row.status, row.attempt, row.evidenceId, row.required], [e.status, e.attempt, e.evidenceId, required]);
    expectedRows[e.checkId] = [required ? '필수' : '선택', labels[e.status], e.attempt + '차', e.evidenceId];
  }
  assert.deepEqual(screen.rows, expectedRows);

  await page.click('#history-nav');
  await page.waitFor(() => document.querySelector('#view details'));
  const historyRows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#view li')].map(li =>
    [li.querySelector('a').dataset.evidenceId, li.textContent])));
  assert.deepEqual(Object.keys(historyRows).sort(), events.map(e => e.evidenceId).sort());
  for (const e of events) {
    const text = historyRows[e.evidenceId];
    assert.ok([e.eventId, e.headSha, labels[e.status], e.attempt + '차 · 순번 ' + e.sequence].every(value => text.includes(value)));
  }

  const report = await stack.request(boardPath(number) + '/handoff', 'Handoff');
  assert.deepEqual([report.prNumber, report.headSha, report.reviewState, report.summaryMode], [number, headSha, review, 'demo']);
  assert.deepEqual([...report.scope].sort(), [...current.keys()].sort());
  const sourceIds = [...current.values()].map(e => e.evidenceId).sort();
  assert.deepEqual(report.evidence.map(e => e.id).sort(), sourceIds);
  assert.ok(report.summary.evidenceIds.length);
  await page.click('#handoff-nav');
  await page.waitFor(() => [...document.querySelectorAll('#view h3')].some(el => el.innerText === '데모 요약'));
  const reportScreen = await page.evaluate(() => {
    const [basis, summary] = document.querySelectorAll('#view section');
    const facts = Object.fromEntries([...basis.querySelectorAll('dt')].map(dt => [dt.innerText, dt.nextElementSibling.textContent]));
    const links = (section, selector) => [...section.querySelectorAll(selector)].map(a => a.getAttribute('href')).sort();
    const sourceLinks = 'a[data-evidence-id]';
    const citations = links(summary, 'h4:last-of-type + ul ' + sourceLinks);
    return { number: facts['대상 PR'], sha: facts['결과 기준 SHA'], review: facts['검토 상태'],
      sources: links(basis, sourceLinks), citations,
      undeclared: links(summary, sourceLinks).filter(path => !citations.includes(path)) };
  });
  assert.deepEqual(reportScreen, { number: '#' + number, sha: headSha, review: reviewLabel[review],
    sources: sourceIds.map(id => '/api/evidence/' + id), citations: report.summary.evidenceIds.map(id => '/api/evidence/' + id).sort(),
    undeclared: [] });
  for (const id of report.summary.evidenceIds) {
    assert.ok(sourceIds.includes(id));
    const source = await stack.request('/api/evidence/' + id, 'Evidence');
    assert.equal(source.prNumber, number);
    assert.equal(source.headSha, headSha);
    assert.equal(source.id, id);
    assert.equal(current.get(source.checkId)?.evidenceId, id);
  }
  if (capture) {
    await page.capture(capture);
    await page.click('#view .row > div:last-child h4:last-of-type + ul a');
    await page.waitFor(() => document.querySelector('dialog[open] .evidence-message'));
    const pr = await page.evaluate(() => [...document.querySelectorAll('dialog dt')].find(dt => dt.textContent === 'PR').nextElementSibling.textContent);
    assert.equal(pr, '#' + number);
    await page.key('Escape');
  }
  return { number, headSha, requiredChecks, review, checkout: current.get('checkout-flow').status,
    checks: board.checks.length, events: events.length, checkedCitationOwners: report.summary.evidenceIds.map(id => [id, number]) };
}

async function rerun(page, number) {
  await page.click('#checks-nav');
  await page.waitFor(selected, number);
  assert.equal(await page.evaluate(() => document.querySelector('#rerun-feedback').textContent), '');
  await submitDemoRerun(page);
}

async function main() {
  assert.equal(process.platform, 'win32');
  if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);
  const switchMode = values['switch-view'];
  if (switchMode) assert.ok(['before', 'after'].includes(switchMode));
  const filterMode = values['filter-link'];
  if (filterMode !== undefined) assert.ok(!switchMode && ['before', 'after'].includes(filterMode));
  if (values['required-count']) assert.equal(filterMode, 'after', '필수 통과 수는 필터 주소를 공유하는 시나리오에서 확인합니다.');
  const resetMode = values['filter-reset'];
  if (resetMode !== undefined) assert.ok(!switchMode && !filterMode && ['before', 'after'].includes(resetMode));
  const outputBase = join(repo, 'tests/e2e/.qa-relay');
  await mkdir(outputBase, { recursive: true });
  const output = values.output ? resolve(values.output) : await mkdtemp(join(outputBase, 'multiple-pr-'));
  if (values.output) await mkdir(output);
  const temp = await realpath(join(process.env.SystemRoot, 'Temp'));
  const scratch = await mkdtemp(join(temp, 'qa-relay-prs-'));
  const run = { scratch, http: [] };
  const multi = new LocalProduct(run, 'multiple'), single = new LocalProduct(run, 'single');
  const browser = new WindowsBrowser(multi);
  const record = { startedAt: new Date().toISOString(), platform: 'Win32NT', windows: release(), node: process.version, cases: [] };
  const posts = [];
  let page, pr42, pr43, initial42, failed43, first42, contract, checksQuery = '';
  const cases = [
    ['multi-start', async () => {
      Object.assign(run, await exportProduct(repo, scratch, values.target));
      contract = await readRerunContract(run.source);
      record.targetCommit = run.sha;
      run.python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
      record.python = command(run.python, ['--version']);
      const examples = join(run.source, 'contracts/examples');
      if (switchMode) {
        const schema = await loadJson(join(run.source, 'contracts/v1.schema.json'));
        if (Object.hasOwn(schema.$defs, 'CheckOverview')) checksQuery = '?include=checks';
      }
      pr42 = await loadJson(join(examples, 'demo.json'));
      pr43 = await loadJson(join(examples, 'additional-pr/pr-43.json'));
      assert.equal(pr42.pr.headSha, pr43.pr.headSha);
      const services = await start(multi, true);
      const prs = (await multi.request('/api/prs', 'PrList')).prs;
      assert.deepEqual(prs, [pr42.pr, pr43.pr]);
      record.browser = await browser.open();
      page = browser.page;
      page.events.on('Network.requestWillBeSent', ({ request }) => {
        const url = new URL(request.url);
        if (url.origin === multi.origin.frontend && request.method === 'POST') posts.push(url.pathname + url.search);
      });
      await page.send('Network.enable');
      await page.send('Page.navigate', { url: multi.origin.frontend + '/' });
      return services;
    }],
    ['initial-42', async () => {
      initial42 = await multi.board();
      return inspectPr(multi, page, pr42, false, 'on_hold');
    }],
    ['desktop-42-to-43', async () => {
      await page.click('#pr-links a[href="/?pr=43"], #pr-links a[href^="/?pr=43&"]');
      return inspectPr(multi, page, pr43, false, 'reviewable');
    }],
    ['rerun-43', async () => {
      await rerun(page, 43);
      const observed = await inspectPr(multi, page, pr43, true, 'on_hold', join(output, 'windows-pr43-failed.png'));
      failed43 = await multi.request(boardPath(43), 'Board');
      assert.deepEqual(await multi.board(), initial42);
      return observed;
    }],
    ['narrow-43-to-42', async () => {
      await page.viewport(320, 740);
      await page.tabTo('#pr-select');
      for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent',
        { type, key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
      await page.waitFor(selected, 42);
      assert.equal(await page.evaluate(() => innerWidth), 320);
      const observed = await inspectPr(multi, page, pr42, false, 'on_hold');
      await page.viewport(1440, 1000);
      return observed;
    }],
    ['rerun-42', async () => {
      await rerun(page, 42);
      const observed = await inspectPr(multi, page, pr42, true, 'reviewable');
      first42 = await multi.board();
      assert.deepEqual(await multi.request(boardPath(43), 'Board'), failed43);
      return observed;
    }],
    ['repeat-42-and-revisit-43', async () => {
      await rerun(page, 42);
      assert.deepEqual(await multi.board(), first42);
      assert.deepEqual(await multi.request(boardPath(43), 'Board'), failed43);
      assert.deepEqual(posts, [43, 42, 42].map((n, i) => rerunRequest(n, contract, posts[i]).path));
      await page.click('#pr-links a[href="/?pr=43"], #pr-links a[href^="/?pr=43&"]');
      return { pr42History: first42.history.length, browserPosts: posts,
        pr43: await inspectPr(multi, page, pr43, true, 'on_hold') };
    }],
    ['default-config-separate-db', async () => {
      const services = await start(single, false);
      assert.notEqual(await realpath(single.env.QA_DB_PATH), await realpath(multi.env.QA_DB_PATH));
      assert.deepEqual((await single.request('/api/prs', 'PrList')).prs, [pr42.pr]);
      await single.request(boardPath(43), 'Error', { status: 404 });
      await page.send('Page.navigate', { url: single.origin.frontend + '/?pr=42' });
      await page.waitFor(origin => location.origin === origin && document.querySelector('tbody tr'), single.origin.frontend);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#pr-select option').length), 1);
      assert.deepEqual(await single.board(), initial42);
      assert.deepEqual(await multi.board(), first42);
      assert.deepEqual(await multi.request(boardPath(43), 'Board'), failed43);
      return { services, listed: [42], unregistered43: 404, single42: initial42.history.length,
        multi42: first42.history.length, multi43: failed43.history.length };
    }],
  ];
  try {
    let blockedBy;
    let selectedCases = cases;
    if (filterMode) selectedCases = [cases[0], ['shared-filter', () =>
      inspectFilterLink(multi, browser, pr42, filterMode, output, values['required-count'])]];
    if (resetMode) selectedCases = [cases[0], ['reset-filters', () => inspectFilterReset(multi, page, pr42, resetMode)]];
    if (switchMode) selectedCases = [cases[0], ...[
      ['handoff', 1440, 42, 43], ['handoff', 320, 43, 42],
      ['history', 1440, 42, 43], ['checks', 320, 43, 42],
    ].map(([view, width, from, to]) => [view + '-' + width,
      () => inspectViewSwitch(page, multi.origin.frontend, view, width, from, to, switchMode, checksQuery)])];
    for (const [id, verify] of selectedCases) {
      if (blockedBy) { record.cases.push({ id, status: 'not_run', blockedBy }); continue; }
      const started = performance.now();
      try { record.cases.push({ id, status: 'passed', observed: await verify(), ms: roundMs(performance.now() - started) }); }
      catch (error) {
        record.cases.push({ id, status: 'failed', error: error.message.replaceAll(scratch, '<임시 폴더>') });
        console.error(error);
        blockedBy = id;
      }
    }
  } finally {
    const cleanupErrors = [];
    const chrome = browser.child;
    try { await browser.close(); }
    catch (error) {
      // Chrome이 응답 전에 CDP 연결을 닫아도, 실제 프로세스가 정상 종료한 경우만 인정한다.
      if (error.message !== '브라우저 연결 종료' || !chrome || await chrome.closed !== 0) cleanupErrors.push(String(error));
    }
    for (const stack of [single, multi]) {
      try { await stack.close(); }
      catch (error) { cleanupErrors.push(String(error)); }
    }
    const actual = await realpath(scratch);
    assert.equal(dirname(actual).toLowerCase(), temp.toLowerCase());
    assert.match(basename(actual), /^qa-relay-prs-[a-z0-9]+$/i);
    await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 250 });
    record.cases.push({ id: 'cleanup', status: cleanupErrors.length ? 'failed' : 'passed', errors: cleanupErrors,
      browserExit: chrome ? await chrome.closed : null,
      ...(filterMode ? { releasedPorts: multi.closed ? multi.ports : null, tempRemoved: true } : {}) });
    record.counts = Object.fromEntries(['passed', 'failed', 'skipped', 'not_run'].map(status =>
      [status, record.cases.filter(item => item.status === status).length]));
    record.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'responses.jsonl'), run.http.map(entry => JSON.stringify(entry) + '\n').join(''));
    await writeFile(join(output, 'result.json'), JSON.stringify(record, null, 2) + '\n');
    console.log(output, record.counts);
    if (record.counts.failed || record.counts.not_run) process.exitCode = 1;
  }
}

await main();
