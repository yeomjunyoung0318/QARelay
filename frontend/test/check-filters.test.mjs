import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';
import { checkOverviewFixture, readFixtureRounds } from './fixture-backend.mjs';

const { initial, after, initialReport } = await readFixtureRounds();
const examples = new URL('../../contracts/examples/', import.meta.url);
const original = JSON.parse(await readFile(new URL('evidence/ev-checkout-blocked.json', examples), 'utf8'));
const other = JSON.parse(await readFile(new URL('additional-pr/pr-43.json', examples), 'utf8')).pr;
const boardPath = '/api/prs/42';
const listGet = 'GET /api/prs';
const firstGets = [listGet, 'GET ' + boardPath + '?include=checks'];
const rerunPath = '/api/demo/prs/42/rerun?include=checks';
const expectedLink = '/?pr=42&scope=required&status=environment_blocked';
const resetButton = '#view .card button';
const initialSummary = '필수 검사 2개 중 1개 통과 · 선택 검사 5개';
const afterSummary = '필수 검사 2개 중 2개 통과 · 선택 검사 5개';

function readScreen() {
  const scope = document.querySelector('select[aria-label="검사 범위"]');
  const status = document.querySelector('select[aria-label="검사 상태"]');
  if (!scope || !status) return false;
  const table = document.querySelector('#view table');
  const button = table.parentElement.querySelector('button');
  return { url: location.pathname + location.search, pr: document.querySelector('#pr-number').textContent,
    sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').textContent,
    summary: document.querySelector('#view-title + p').innerText, reviewedAt: document.querySelector('#reviewed-at').dateTime,
    scope: scope.value, status: status.value, rows: [...table.tBodies[0].rows].map(row =>
      [row.cells[0].firstElementChild.textContent, row.querySelector('.badge').textContent]), empty: table.hidden,
    resetAction: button?.getClientRects().length ? button.textContent : null,
    historyLength: history.length, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
}

async function selectByKeyboard(page, label, value) {
  const selector = 'select[aria-label="' + label + '"]';
  await page.tabTo(selector);
  const index = await page.evaluate((selector, value) =>
    [...document.querySelector(selector).options].findIndex(option => option.value === value), selector, value);
  assert.ok(index >= 0);
  for (const key of ['Home', ...Array(index).fill('ArrowDown')]) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : 40 });
    }
  }
  assert.ok(await page.evaluate((selector, value) => document.activeElement.matches(selector) &&
    document.activeElement.value === value, selector, value));
}

test('Windows Chrome 검사 필터 주소와 현재 서버 결과', async t => {
  let board = initial, prs = [initial.pr, other], legacy = false;
  const requests = [], posts = [], browserRequests = [];
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    let body, status = 200;
    if (req.method === 'GET' && req.url === '/api/prs') body = { schemaVersion: 1, prs };
    if (req.method === 'GET' && req.url === boardPath + '?include=checks') body = legacy ? board : checkOverviewFixture(board);
    if (req.method === 'GET' && req.url === boardPath) body = board;
    if (req.method === 'GET' && req.url === boardPath + '/handoff?include=checks') {
      res.setHeader('QA-Reviewed-At', initial.reviewedAt);
      body = { schemaVersion: 1, report: initialReport, checks: initial.checks };
    }
    if (req.method === 'GET' && req.url === '/api/evidence/' + original.id) body = original;
    if (req.method === 'POST' && req.url === rerunPath) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const post = { type: req.headers['content-type'], body: JSON.parse(Buffer.concat(chunks)) };
      posts.push(post);
      if (post.body.expectedHeadSha === board.pr.headSha) {
        board = after;
        body = legacy ? board : checkOverviewFixture(board);
      } else {
        status = 412;
        body = { schemaVersion: 1, error: '합성 대상 불일치' };
      }
    }
    res.writeHead(body ? status : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body ?? { schemaVersion: 1, error: '합성 경로 없음' }));
  });
  const work = fileURLToPath(new URL('../.qa-relay/', import.meta.url));
  await mkdir(work, { recursive: true });
  const root = await realpath(work), scratch = await mkdtemp(join(root, 'check-filters-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  let browser, page;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), root.toLowerCase());
      await rm(scratch, { recursive: true, maxRetries: 4, retryDelay: 100 });
    }
  });
  await stack.prepare();
  upstream.listen(stack.ports.backend, '127.0.0.1');
  await once(upstream, 'listening');
  await stack.start('frontend');
  const captureDir = process.env.QA_CHECK_FILTER_CAPTURE_DIR;
  if (captureDir) await mkdir(captureDir, { recursive: true });

  async function newProfile(name) {
    if (browser) await browser.close();
    const dir = join(scratch, name);
    await mkdir(dir);
    browser = new WindowsBrowser({ dir });
    const environment = await browser.open();
    page = browser.page;
    await page.send('Network.enable');
    page.events.on('Network.requestWillBeSent', ({ request }) => {
      if (/^https?:/.test(request.url)) browserRequests.push(request.method + ' ' + request.url);
    });
    return environment;
  }

  async function visit(path) {
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    const start = requests.length;
    await page.send('Page.navigate', { url: stack.origin.frontend + path });
    return start;
  }

  async function openChecks(path) {
    const start = await visit(path);
    const screen = await page.waitFor(readScreen);
    assert.deepEqual(requests.slice(start), firstGets);
    return screen;
  }

  async function verifyReset(activate) {
    const before = await page.evaluate(readScreen);
    assert.deepEqual([before.resetAction, before.rows, before.overflow], ['필터 해제', [], 0]);
    const start = requests.length, browserStart = browserRequests.length;
    await activate();
    const cleared = await page.evaluate(readScreen);
    assert.deepEqual([cleared.scope, cleared.status, cleared.url, cleared.empty, cleared.resetAction, cleared.overflow],
      ['all', 'all', '/?pr=' + board.pr.number, false, null, 0]);
    assert.deepEqual([cleared.pr, cleared.sha, cleared.review, cleared.historyLength],
      [before.pr, before.sha, before.review, before.historyLength]);
    assert.deepEqual([cleared.summary, cleared.reviewedAt], [before.summary, before.reviewedAt]);
    assert.deepEqual(cleared.rows.map(([id]) => id), board.checks.map(check => check.checkId));
    assert.deepEqual(await page.evaluate(() => [
      document.activeElement.matches('#view select[aria-label="검사 범위"]') && document.activeElement.getClientRects().length > 0,
      document.querySelector('#view [role="status"]').textContent,
    ]), [true, '검사 ' + board.checks.length + '개 표시']);
    assert.deepEqual(browserRequests.slice(browserStart), []);
    assert.deepEqual(requests.slice(start), []);
    return cleared;
  }

  const environment = await newProfile('sender');
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  const evidence = { browser: environment.browser, platform: environment.platform, reruns: {} };
  await t.test('기본 주소에서 키보드로 두 조건을 선택하고 전체 조건으로 되돌리기', async () => {
    const initialScreen = await openChecks('/');
    assert.deepEqual([initialScreen.url, initialScreen.scope, initialScreen.status, initialScreen.rows.length],
      ['/', 'all', 'all', 7]);
    assert.deepEqual([initialScreen.summary, initialScreen.reviewedAt], [initialSummary, initial.reviewedAt]);
    assert.equal(initialScreen.resetAction, null);
    const start = requests.length, browserStart = browserRequests.length;
    await selectByKeyboard(page, '검사 범위', 'required');
    assert.equal(await page.evaluate(() => location.search), '?pr=42&scope=required');
    await selectByKeyboard(page, '검사 상태', 'environment_blocked');
    const selected = await page.evaluate(readScreen);
    assert.equal(selected.url, expectedLink);
    assert.deepEqual(selected.rows, [['checkout-flow', '환경 차단']]);
    assert.equal(selected.summary, initialSummary);
    assert.equal(selected.resetAction, null);
    assert.equal(selected.review, '검토 보류');
    await selectByKeyboard(page, '검사 범위', 'all');
    assert.equal(await page.evaluate(() => location.search), '?pr=42&status=environment_blocked');
    await selectByKeyboard(page, '검사 상태', 'all');
    const reset = await page.evaluate(readScreen);
    assert.deepEqual([reset.url, reset.scope, reset.status, reset.rows.length], ['/?pr=42', 'all', 'all', 7]);
    assert.deepEqual([selected.historyLength, reset.historyLength], [initialScreen.historyLength, initialScreen.historyLength]);
    assert.deepEqual(browserRequests.slice(browserStart), []);
    assert.deepEqual(requests.slice(start), []);
    Object.assign(evidence, { selected, filterRequests: browserRequests.slice(browserStart),
      addedHistoryEntries: reset.historyLength - initialScreen.historyLength });
  });

  await newProfile('recipient');
  await page.viewport(320, 840);
  prs = [other, initial.pr];
  await t.test('새 프로필에서 명시한 PR의 한 행, 외부 상태 변경 뒤 새로고침에서 빈 결과와 최신 판정', async () => {
    const openStart = requests.length;
    const opened = await openChecks(evidence.selected.url);
    const openRequests = requests.slice(openStart);
    assert.deepEqual([opened.pr, opened.sha, opened.scope, opened.status, opened.rows, opened.review, opened.overflow],
      ['PR #42', initial.pr.headSha, 'required', 'environment_blocked', evidence.selected.rows, '검토 보류', 0]);
    assert.deepEqual([opened.summary, opened.reviewedAt], [initialSummary, initial.reviewedAt]);
    if (captureDir) await page.capture(join(captureDir, 'required-blocked-320.png'), true);
    const filterStart = requests.length;
    await selectByKeyboard(page, '검사 범위', 'optional');
    const optionalBlocked = await page.evaluate(readScreen);
    assert.deepEqual([optionalBlocked.rows, optionalBlocked.summary, optionalBlocked.overflow], [[], initialSummary, 0]);
    await selectByKeyboard(page, '검사 범위', 'required');
    assert.deepEqual(requests.slice(filterStart), []);
    board = after;
    const start = requests.length;
    await page.send('Page.reload', { ignoreCache: true });
    await page.waitFor(() => document.querySelector('#review-state')?.textContent === '검토 가능');
    const reloaded = await page.evaluate(readScreen);
    assert.deepEqual([reloaded.url, reloaded.scope, reloaded.status, reloaded.rows, reloaded.empty, reloaded.overflow],
      [opened.url, 'required', 'environment_blocked', [], true, 0]);
    assert.deepEqual([reloaded.sha, reloaded.summary, reloaded.reviewedAt], [opened.sha, afterSummary, after.reviewedAt]);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('조건에 맞는 검사가 없습니다.')));
    assert.deepEqual(requests.slice(start), firstGets);
    if (captureDir) await page.capture(join(captureDir, 'latest-empty-320.png'), true);
    Object.assign(evidence, { opened, openRequests, reloaded, reloadRequests: requests.slice(start) });
  });

  await t.test('390px에서 두 조건을 Space 한 번으로 해제하고 뒤로 가기로 같은 전체 목록 복원', async () => {
    board = after;
    await page.viewport(390, 844);
    const opened = await openChecks(expectedLink);
    assert.deepEqual([opened.scope, opened.status, opened.review], ['required', 'environment_blocked', '검토 가능']);
    await page.tabTo(resetButton);
    if (captureDir) await page.capture(join(captureDir, 'empty-reset-390.png'), true);
    const cleared = await verifyReset(() => page.key('Space'));
    assert.deepEqual(cleared.rows.slice(1, 3), [['checkout-flow', '통과'], ['report-format', '실패']]);
    assert.ok(await page.evaluate(() => {
      const control = document.activeElement;
      const { top, bottom } = control.getBoundingClientRect();
      return control.matches(':focus-visible') && top >= 0 && bottom <= innerHeight;
    }));
    if (captureDir) await page.capture(join(captureDir, 'cleared-focus-390.png'), true);
    await page.click('#history-nav');
    await page.waitFor(() => document.querySelector('#view').innerText.includes('수신 이벤트 9건'));
    await page.evaluate(() => history.back());
    const restored = await page.waitFor(readScreen);
    assert.deepEqual([restored.url, restored.scope, restored.status, restored.rows],
      [cleared.url, 'all', 'all', cleared.rows]);
  });

  await t.test('상태 또는 범위 한 조건으로 비어 있는 공유 주소에서 포인터 한 번으로 전체 복원', async () => {
    board = after;
    const opened = await openChecks('/?pr=42&status=environment_blocked');
    assert.deepEqual([opened.scope, opened.status], ['all', 'environment_blocked']);
    await verifyReset(() => page.click(resetButton));
    board = { ...after, checks: after.checks.filter(check => check.required),
      history: after.history.filter(event => after.pr.requiredChecks.includes(event.checkId)) };
    const requiredOnly = await openChecks('/?pr=42&scope=optional');
    assert.deepEqual([requiredOnly.scope, requiredOnly.status], ['optional', 'all']);
    await verifyReset(() => page.click(resetButton));
  });

  for (const mode of ['CheckOverview', '구형 Board']) {
    await t.test(mode + '에서 조건부 재실행 후 선택 유지', async () => {
      board = initial;
      legacy = mode === '구형 Board';
      const before = await openChecks(expectedLink);
      assert.equal(before.summary, initialSummary);
      const start = requests.length, beforePosts = posts.length;
      await page.tabTo('#rerun');
      await page.key('Space');
      await page.waitFor(() => document.querySelector('#rerun-feedback')?.textContent.includes('현재 이력 9건'));
      const current = await page.evaluate(readScreen);
      assert.deepEqual([current.url, current.scope, current.status, current.rows, current.empty, current.review, current.historyLength],
        [before.url, 'required', 'environment_blocked', [], true, '검토 가능', before.historyLength]);
      assert.deepEqual([current.sha, current.summary, current.reviewedAt], [before.sha, afterSummary, after.reviewedAt]);
      assert.deepEqual(requests.slice(start), ['POST ' + rerunPath]);
      assert.deepEqual(posts.slice(beforePosts), [{ type: 'application/json', body: { expectedHeadSha: before.sha } }]);
      const feedback = await page.evaluate(() => document.querySelector('#rerun-feedback').textContent);
      assert.equal(feedback, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 9건입니다.');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'rerun');
      evidence.reruns[mode] = { url: current.url, review: current.review, rows: current.rows.length,
        summary: current.summary, reviewedAt: current.reviewedAt, feedback, requests: requests.slice(start), post: posts[beforePosts] };
      await verifyReset(() => page.click(resetButton));
      assert.equal(await page.evaluate(() => document.querySelector('#rerun-feedback').textContent), feedback);
    });
  }

  legacy = false;
  await t.test('대상 변경 412 후 조건을 바꿔도 현재 보드 재조회에서 선택 유지', async () => {
    board = initial;
    await openChecks(expectedLink);
    const start = requests.length;
    board = { ...initial, pr: { ...initial.pr, headSha: '3'.repeat(40) }, reviewedAt: '2026-01-12T11:00:00Z',
      checks: initial.pr.requiredChecks.map(checkId => ({ checkId, required: true, status: 'not_run',
        reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null })) };
    prs = [other, board.pr];
    await page.tabTo('#rerun');
    await page.key('Space');
    await page.waitFor(() => document.querySelector('#rerun')?.disabled);
    const recovery = '#rerun-feedback a';
    assert.equal(await page.evaluate(css => document.querySelector(css).getAttribute('href'), recovery), expectedLink);
    await selectByKeyboard(page, '검사 상태', 'all');
    const updated = '/?pr=42&scope=required';
    assert.equal(await page.evaluate(css => document.querySelector(css).getAttribute('href'), recovery), updated);
    await page.tabTo(recovery);
    await page.key('Enter');
    await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha, board.pr.headSha);
    const recovered = await page.evaluate(readScreen);
    assert.deepEqual([recovered.url, recovered.scope, recovered.status], [updated, 'required', 'all']);
    assert.deepEqual(recovered.rows, [['unit-tests', '미실행'], ['checkout-flow', '미실행']]);
    assert.deepEqual([recovered.summary, recovered.reviewedAt], ['필수 검사 2개 중 0개 통과 · 선택 검사 0개', board.reviewedAt]);
    assert.deepEqual(requests.slice(start), ['POST ' + rerunPath, ...firstGets]);
  });
  await t.test('검사가 원래 0개인 PR과 조회 실패에서는 필터 해제 동작을 제공하지 않음', async () => {
    board = { ...initial, pr: { ...initial.pr, requiredChecks: [] }, checks: [], history: [] };
    prs = [board.pr, other];
    for (const path of ['/?pr=42', expectedLink]) {
      const screen = await openChecks(path);
      assert.deepEqual([screen.rows, screen.empty, screen.resetAction], [[], true, null]);
      assert.equal(screen.summary, '필수 검사 0개 중 0개 통과 · 선택 검사 0개');
    }
    const start = await visit('/?pr=43&status=failed');
    await page.waitFor(() => document.querySelector('#page-status a')?.textContent === '다시 조회');
    assert.deepEqual(requests.slice(start), [listGet, 'GET /api/prs/43?include=checks']);
    assert.equal(await page.evaluate(() => document.querySelector('#view button')), null);
  });
  await t.test('선택 검사 통과·실패를 골라도 필수 미실행은 0개 통과로 표시', async () => {
    const requiredId = 'browser-compat';
    board = { ...initial, pr: { ...initial.pr, requiredChecks: [requiredId] },
      checks: initial.checks.map(row => ({ ...row, required: row.checkId === requiredId })) };
    prs = [board.pr, other];
    const passed = await openChecks('/?pr=42&scope=optional&status=passed');
    assert.deepEqual([passed.summary, passed.rows, passed.review],
      ['필수 검사 1개 중 0개 통과 · 선택 검사 6개', [['unit-tests', '통과']], '검토 보류']);
    const start = requests.length;
    await selectByKeyboard(page, '검사 상태', 'failed');
    const failed = await page.evaluate(readScreen);
    assert.deepEqual([failed.summary, failed.rows], [passed.summary, [['report-format', '실패']]]);
    assert.deepEqual(requests.slice(start), []);
  });
  await t.test('일곱 상태가 모두 필수인 구형 Board에서 현재 SHA의 통과 한 건만 집계', async () => {
    const requiredChecks = initial.checks.map(row => row.checkId);
    board = { ...initial, pr: { ...initial.pr, requiredChecks }, checks: initial.checks.map(row => ({ ...row, required: true })) };
    assert.ok(board.history.some(event => event.headSha !== board.pr.headSha && event.checkId === 'checkout-flow' && event.status === 'passed'));
    prs = [board.pr, other];
    legacy = true;
    const screen = await openChecks('/?pr=42&scope=required');
    assert.deepEqual([screen.summary, screen.rows.length, screen.review], ['필수 검사 7개 중 1개 통과 · 선택 검사 0개', 7, '검토 보류']);
  });
  legacy = false;
  board = initial;
  prs = [other, initial.pr];
  await t.test('일곱 상태의 유효한 주소에서 해당 행과 범위 선택 복원', async () => {
    for (const row of initial.checks) {
      const scope = row.required ? 'required' : 'optional';
      const screen = await openChecks('/?pr=42&scope=' + scope + '&status=' + row.status);
      assert.deepEqual([screen.scope, screen.status, screen.rows.map(check => check[0])], [scope, row.status, [row.checkId]]);
      assert.equal(screen.summary, initialSummary);
    }
  });
  for (const [query, scope, status, ids] of [
    ['scope=other&status=unknown', 'all', 'unknown', ['coverage']],
    ['scope=required&status=other', 'required', 'all', ['unit-tests', 'checkout-flow']],
    ['scope=required&scope=required&status=failed', 'all', 'failed', ['report-format']],
    ['scope=optional&status=pending&status=unknown', 'optional', 'all', initial.checks.filter(r => !r.required).map(r => r.checkId)],
    ['scope=&status=all', 'all', 'all', initial.checks.map(r => r.checkId)],
  ]) {
    await t.test('초기 주소 ' + query + '에서 조건별 해석', async () => {
      const screen = await openChecks('/?pr=42&' + query);
      assert.deepEqual([screen.scope, screen.status, screen.rows.map(row => row[0]), screen.review],
        [scope, status, ids, '검토 보류']);
    });
  }

  await t.test('이력·상세 보고서·제출 시도 주소와 원본 요청 분리', async () => {
    await openChecks(expectedLink);
    const start = requests.length;
    await page.click('#history-nav');
    await page.waitFor(() => document.querySelector('#view')?.innerText.includes('수신 이벤트 8건'));
    assert.equal(await page.evaluate(() => location.search), '?pr=42&view=history');
    await page.click('#handoff-nav');
    await page.waitFor(() => document.querySelector('#save-report'));
    assert.equal(await page.evaluate(() => location.search), '?pr=42&view=handoff');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view table tbody tr').length), 7);
    assert.deepEqual(requests.slice(start), [listGet, 'GET ' + boardPath, listGet, 'GET ' + boardPath + '/handoff?include=checks']);
    board = structuredClone(initial);
    Object.assign(board.checks.find(row => row.checkId === 'checkout-flow'),
      { status: 'unknown', reason: 'evidence_missing', evidenceId: null, sourceUrl: null });
    await openChecks('/?pr=42&scope=required&status=unknown');
    const submitted = '/?pr=42&view=history&headSha=' + initial.pr.headSha + '&checkId=checkout-flow&attempt=1';
    const entry = '#view tbody a[href*="view=history"]';
    assert.equal(await page.evaluate(css => document.querySelector(css).getAttribute('href'), entry), submitted);
    const attemptStart = requests.length;
    await page.click(entry);
    await page.waitFor(() => document.activeElement.matches('#view details summary'));
    const link = '#view a[data-evidence-id="ev-checkout-blocked"]';
    await page.tabTo(link);
    await page.key('Enter');
    const shown = await sourceDialog(page);
    assert.deepEqual([shown.id, shown.facts.PR, shown.facts.SHA], [original.id, '#42', initial.pr.headSha]);
    assert.deepEqual(requests.slice(attemptStart), [listGet, 'GET ' + boardPath, 'GET /api/evidence/' + original.id]);
    const directStart = await visit(submitted + '&scope=optional&status=failed');
    await page.waitFor(() => document.activeElement.matches('#view details summary'));
    assert.equal(await page.evaluate(css => document.querySelector(css).dataset.evidenceId, link), original.id);
    assert.deepEqual(requests.slice(directStart), [listGet, 'GET ' + boardPath]);
  });
  if (captureDir) await writeFile(join(captureDir, 'filter-link.json'), JSON.stringify(evidence, null, 2) + '\n');
});
