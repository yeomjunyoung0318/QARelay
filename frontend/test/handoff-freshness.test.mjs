import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { launch, stopTree, within } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { checkOverviewFixture } from './fixture-backend.mjs';

const examples = new URL('../../contracts/examples/', import.meta.url);
const readExample = async name => JSON.parse(await readFile(new URL(name, examples), 'utf8'));
const initial = await readExample('board.json');
const template = await readExample('handoff.json');
const latestTime = '2026-01-12T11:45:00Z';
const prPath = '/api/prs/' + initial.pr.number;
let scenario, counts, upstream, frontend, origin, dir, browser, page;

function createScenario({ pass = false, noSummary = false, header = latestTime, legacy = false } = {}) {
  const board = structuredClone(initial);
  const report = structuredClone(template);
  const row = board.checks.find(check => check.checkId === 'checkout-flow');
  const source = report.evidence.find(entry => entry.id === row.evidenceId);
  const id = pass ? 'ev-checkout-pass' : 'ev-checkout-skipped';
  Object.assign(row, { attempt: 2, status: pass ? 'passed' : 'skipped', evidenceId: id, sourceUrl: '/api/evidence/' + id });
  Object.assign(source, { id, sourceUrl: row.sourceUrl });
  board.reviewedAt = latestTime;
  board.reviewState = report.reviewState = pass ? 'reviewable' : 'on_hold';
  report.generatedAt = '2026-01-12T12:00:00Z';
  if (pass) report.unverified = report.unverified.filter(checkId => checkId !== row.checkId);
  if (noSummary) Object.assign(report, { summaryMode: 'unavailable', summary: null });
  else Object.assign(report.summary, { summary: '새 검사 근거가 수집됐다.', evidenceIds: [id], unresolved: [], nextSteps: [] });
  report.scope.reverse();
  report.evidence.reverse();
  return { board, report, id, header, legacy, status: 200 };
}

function reset(settings) {
  scenario = createScenario(settings);
  counts = { board: 0, overview: 0, report: 0, rerun: 0 };
}

async function serve(req, res) {
  let body, status = 200;
  if (req.url === '/api/prs') body = { schemaVersion: 1, prs: [initial.pr] };
  else if (req.method === 'GET' && req.url === prPath + '?include=checks') {
    counts.overview++;
    body = checkOverviewFixture(scenario.board);
  } else if (req.url === prPath) {
    counts.board++;
    body = scenario.board;
    if (scenario.pauseBoard) {
      const paused = scenario.pauseBoard;
      res.once('close', () => paused.closed.resolve(res.writableEnded));
      paused.started.resolve();
      await paused.release.promise;
      if (res.destroyed) return;
    }
  } else if ([prPath + '/handoff', prPath + '/handoff?include=checks'].includes(req.url)) {
    counts.report++;
    if (scenario.header !== null) res.setHeader('QA-Reviewed-At', scenario.header);
    res.setHeader('X-Fixture-Only', 'synthetic');
    status = scenario.status;
    body = { schemaVersion: 1, error: '합성 보고서 조회 오류' };
    if (status === 200) {
      body = req.url.endsWith('?include=checks') && !scenario.legacy ?
        { schemaVersion: 1, report: scenario.report, checks: scenario.board.checks } : scenario.report;
    }
  } else if (req.url === '/api/demo/prs/' + initial.pr.number + '/rerun?include=checks' && req.method === 'POST') {
    counts.rerun++;
    status = scenario.rerunStatus ?? 200;
    body = status === 412 ? { schemaVersion: 1, error: '대상 커밋 변경' } :
      (scenario.legacy ? scenario.board : checkOverviewFixture(scenario.board));
  } else {
    status = 404;
    body = { schemaVersion: 1, error: '합성 자료 없음' };
  }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

before(async () => {
  upstream = createServer(serve);
  const backendPort = await listen(upstream);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  origin = 'http://127.0.0.1:' + port;
  frontend = launch(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, QA_FRONTEND_PORT: String(port), QA_BACKEND_URL: 'http://127.0.0.1:' + backendPort },
  });
  await within(once(frontend.processHandle.stdout, 'data'), 5000, '프론트 기동 시간 초과');
});

after(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    try {
      if (frontend) await stopTree(frontend);
    } finally {
      if (upstream?.listening) {
        const stopped = once(upstream, 'close');
        upstream.close();
        upstream.closeAllConnections();
        await stopped;
      }
      if (dir) {
        assert.equal(dirname(await realpath(dir)).toLowerCase(), (await realpath(tmpdir())).toLowerCase());
        await rm(dir, { recursive: true, maxRetries: 4, retryDelay: 100 });
      }
    }
  }
});

test('HTTP 프록시가 성공 보고서의 단일 UTC만 전달하고 JSON·오류를 보존한다', async () => {
  for (const [header, status, expected] of [
    [latestTime, 200, latestTime], ['2024-02-29T12:00:00.123456Z', 200, '2024-02-29T12:00:00.123456Z'],
    [null, 200, null], ['2026-02-30T12:00:00Z', 200, null], ['2026-01-12T24:00:00Z', 200, null],
    [latestTime.replace('Z', '+00:00'), 200, null], [[latestTime, latestTime], 200, null], [latestTime, 503, null],
  ]) {
    reset({ header });
    scenario.status = status;
    const res = await fetch(origin + prPath + '/handoff');
    assert.equal(res.status, status);
    assert.equal(res.headers.get('QA-Reviewed-At'), expected);
    assert.equal(res.headers.get('X-Fixture-Only'), null);
    assert.deepEqual(await res.json(), status === 200 ? scenario.report : { schemaVersion: 1, error: '합성 보고서 조회 오류' });
  }
});

async function openReport() {
  await page.send('Page.navigate', { url: 'about:blank' });
  await page.waitFor(() => location.href === 'about:blank');
  await page.send('Page.navigate', { url: origin + '/?pr=' + initial.pr.number + '&view=handoff' });
}

async function expectReport(boardReads, { reruns = 0, reports = 1, overview = 0 } = {}) {
  const display = await page.waitFor(id => {
    const panel = document.querySelector('#view');
    const source = panel?.querySelector('section [data-evidence-id="' + id + '"]');
    if (!source) return false;
    const time = document.querySelector('#reviewed-at');
    const facts = Object.fromEntries([...panel.querySelectorAll('dt')].map(term =>
      [term.textContent, term.nextElementSibling.textContent]));
    const checkout = [...panel.querySelectorAll('tbody tr')].find(row => row.cells[0].firstElementChild.textContent === 'checkout-flow');
    return { time: time.dateTime, timeText: time.textContent, state: document.querySelector('#review-state').textContent,
      facts, sourcePath: source.getAttribute('href'), report: panel.innerText,
      checkout: checkout && [checkout.querySelector('.badge').textContent, checkout.querySelector('a')?.dataset.evidenceId],
      rows: panel.querySelectorAll('tbody tr').length, boardLink: panel.querySelector('a[href="/?pr=42"]')?.textContent };
  }, scenario.id);
  assert.equal(display.time, latestTime);
  assert.equal(display.timeText, '2026-01-12 11:45:00 UTC');
  assert.equal(display.state, scenario.report.reviewState === 'reviewable' ? '검토 가능' : '검토 보류');
  assert.equal(display.facts['검토 상태'], display.state);
  assert.equal(display.facts['판정 기준 시각'], display.timeText);
  assert.equal(display.facts['생성 시각'], '2026-01-12 12:00:00 UTC');
  assert.equal(display.sourcePath, '/api/evidence/' + scenario.id);
  assert.equal(display.rows, scenario.legacy ? 0 : scenario.board.checks.length);
  if (scenario.legacy) {
    assert.equal(display.boardLink, '검사 보드 열기');
  } else {
    const checkout = scenario.board.checks.find(row => row.checkId === 'checkout-flow');
    assert.deepEqual(display.checkout, [{ passed: '통과', skipped: '건너뜀' }[checkout.status], checkout.evidenceId]);
  }
  assert.ok(display.report.includes(scenario.report.summaryMode === 'unavailable' ? '요약 미제공' : '데모 요약'));
  assert.deepEqual(counts, { board: boardReads, overview, report: reports, rerun: reruns });
}

test('Windows 브라우저의 보고서 근거·판정 기준 시각과 요청 횟수', async t => {
  dir = await mkdtemp(join(tmpdir(), 'qa-handoff-'));
  browser = new WindowsBrowser({ dir });
  const environment = await browser.open();
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  page = browser.page;
  for (const [name, settings, boardReads] of [
    ['보류 유지', {}, 0], ['검토 가능으로 변경', { pass: true }, 0],
    ['AI 미제공', { noSummary: true }, 0], ['구버전·유효 헤더', { legacy: true }, 0],
    ['구버전·증빙 순서 변경', { legacy: true, header: null, pass: true }, 1],
    ['UTC 오류', { legacy: true, header: 'not-a-time' }, 1], ['헤더 중복', { legacy: true, header: [latestTime, latestTime] }, 1],
  ]) {
    await t.test(name, async () => {
      reset(settings);
      await openReport();
      await expectReport(boardReads);
    });
  }
  const legacy = { legacy: true, header: null };
  for (const [name, settings, change, reads] of [
    ['보고서 PR 불일치', {}, () => { scenario.report.prNumber++; }, 0],
    ['보고서 SHA 불일치', {}, () => { scenario.report.headSha = 'f'.repeat(40); }, 0],
    ['구버전 보드 PR 불일치', legacy, () => { scenario.board.pr.number++; }, 1],
    ['구버전 보드 SHA 불일치', legacy, () => { scenario.board.pr.headSha = 'f'.repeat(40); }, 1],
    ['구버전 판정 불일치', legacy, () => { scenario.board.reviewState = 'reviewable'; }, 1],
    ['구버전 범위 불일치', legacy, () => { scenario.board.checks.pop(); }, 1],
    ['구버전 원본 ID 불일치', legacy, () => { scenario.board.checks[0].evidenceId = 'ev-new'; }, 1],
    ['구버전 원본 링크 불일치', legacy, () => { scenario.board.checks[0].sourceUrl = '/api/evidence/ev-new'; }, 1],
    ['보고서 HTTP 오류', {}, () => { scenario.status = 503; }, 0],
  ]) {
    await t.test(name, async () => {
      reset(settings); change();
      await openReport();
      await page.waitFor(() => document.querySelector('#view')?.innerText.includes('보고서 조회 실패'));
      assert.ok(await page.evaluate(() => !!document.querySelector('#view a[href]') && !document.querySelector('#view dl')));
      assert.deepEqual(await page.evaluate(() => [document.querySelector('#review-state').innerText,
        document.querySelector('#reviewed-at').innerText, document.querySelector('#reviewed-at').dateTime]),
      ['판정 미확인', '미확인', '']);
      assert.deepEqual(counts, { board: reads, overview: 0, report: 1, rerun: 0 });
    });
  }
  for (const action of ['재실행', '대상 변경 후 재실행', '검사 화면 이동']) {
    await t.test('구버전 보드 호환 조회 중 ' + action, async () => {
      reset({ legacy: true, header: null });
      const paused = { started: Promise.withResolvers(), release: Promise.withResolvers(), closed: Promise.withResolvers() };
      scenario.pauseBoard = paused;
      try {
        await openReport();
        await within(paused.started.promise, 5000, '호환 조회 대기 시간 초과');
        assert.deepEqual(await page.evaluate(() => [document.querySelector('#review-state').innerText,
          document.querySelector('#reviewed-at').dateTime]), ['판정 미확인', '']);
        scenario = createScenario({ pass: true });
        if (action === '대상 변경 후 재실행') scenario.rerunStatus = 412;
        await page.click(action === '검사 화면 이동' ? '#checks-nav' : '#rerun');
        assert.equal(await within(paused.closed.promise, 5000, '상류 요청 중단 대기 시간 초과'), false);
      } finally { paused.release.resolve(); }
      if (action === '재실행') {
        await expectReport(1, { overview: 1, reports: 2, reruns: 1 });
      } else if (action === '대상 변경 후 재실행') {
        await page.waitFor(() => document.querySelector('#view')?.innerText.includes('새 대상의 보고서를 볼 수 있습니다.'));
        assert.ok(await page.evaluate(() => document.querySelector('#rerun').disabled &&
          document.activeElement.matches('#rerun-feedback a[href="/?pr=42&view=handoff"]')));
        assert.deepEqual(counts, { board: 1, overview: 1, report: 1, rerun: 1 });
      } else {
        await page.waitFor(() => !!document.querySelector('#view tbody tr'));
        assert.deepEqual(counts, { board: 1, overview: 1, report: 1, rerun: 0 });
        assert.equal(await page.evaluate(() => document.querySelector('#view-title').textContent), '대상 커밋의 검사');
      }
    });
  }
});
