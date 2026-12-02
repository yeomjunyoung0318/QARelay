import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct, within } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { checkOverviewFixture, readFixtureRounds, readRecordedPr48Board } from './fixture-backend.mjs';

const samples = await readFixtureRounds();
const number = samples.initial.pr.number;
const boardPath = '/api/prs/' + number;
const reportPath = boardPath + '/handoff?include=checks';
const postPath = '/api/demo/prs/' + number + '/rerun?include=checks';
const boardGet = 'GET ' + boardPath, reportGet = 'GET ' + reportPath, rerunPost = 'POST ' + postPath;
const overviewGet = boardGet + '?include=checks';
const firstRequests = ['GET /api/prs', reportGet];
const otherSha = 'b'.repeat(40);
const oldEvent = samples.initial.history.find(event => event.headSha !== samples.initial.pr.headSha && event.evidenceId);
const oldSource = JSON.parse(await readFile(new URL('../../contracts/examples/evidence/' + oldEvent.evidenceId + '.json', import.meta.url), 'utf8'));

function changeTarget(fixture) {
  const pr = { ...fixture.board.pr, headSha: otherSha };
  const checks = pr.requiredChecks.map(checkId => ({ checkId, required: true, status: 'not_run', reason: 'missing_event',
    attempt: null, evidenceId: null, sourceUrl: null }));
  fixture.board = { ...fixture.board, pr, checks, reviewState: 'on_hold', reviewedAt: '2026-01-13T12:00:00Z' };
  fixture.report = { ...fixture.report, headSha: otherSha, reviewState: 'on_hold', generatedAt: fixture.board.reviewedAt,
    scope: pr.requiredChecks, unverified: pr.requiredChecks, evidence: [], summaryMode: 'unavailable', summary: null };
  fixture.after = fixture.board;
  fixture.afterReport = fixture.report;
}

test('Windows Chrome에서 보고서를 직접 열고 표시된 대상으로 재실행', async t => {
  let fixture;
  const requests = [], posts = [];
  function reset(options = {}) {
    const { initial: board, initialReport: report, after, afterReport } = structuredClone(samples);
    fixture = { board, report, after, afterReport, readChecks: checkOverviewFixture, ...options };
    requests.length = posts.length = 0;
  }
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    const pr = fixture.report.prNumber;
    const path = '/api/prs/' + pr;
    function send(status, value) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    }
    if (req.method === 'GET' && req.url === '/api/prs') return send(200, { schemaVersion: 1, prs: [fixture.board.pr] });
    if (req.method === 'GET' && req.url === path + '/handoff?include=checks') {
      if (!fixture.noHeader) res.setHeader('QA-Reviewed-At', fixture.board.reviewedAt);
      return send(200, fixture.plain ? fixture.report : { schemaVersion: 1, report: fixture.report, checks: fixture.board.checks });
    }
    if (req.method === 'GET' && req.url === path) return send(200, fixture.board);
    if (req.method === 'GET' && req.url === path + '?include=checks') {
      const gate = fixture.pauseBoard;
      if (gate) {
        fixture.pauseBoard = undefined;
        res.once('close', () => gate.closed.resolve(res.writableEnded));
        gate.started.resolve();
        await gate.release.promise;
        if (res.destroyed) return;
      }
      if (fixture.boardStatus) return send(fixture.boardStatus, { schemaVersion: 1, error: '합성 보드 조회 오류' });
      return send(200, fixture.readChecks(fixture.board));
    }
    if (req.method === 'POST' && req.url === '/api/demo/prs/' + pr + '/rerun?include=checks') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      posts.push({ type: req.headers['content-type'], raw });
      if (fixture.changeBeforePost) changeTarget(fixture);
      if (fixture.postStatus) return send(fixture.postStatus, { schemaVersion: 1, error: '합성 재실행 오류' });
      const { expectedHeadSha } = JSON.parse(raw || '{}');
      if (expectedHeadSha !== undefined && expectedHeadSha !== fixture.board.pr.headSha) {
        return send(412, { schemaVersion: 1, error: '대상 변경' });
      }
      fixture.board = fixture.after;
      fixture.report = fixture.afterReport;
      return send(200, fixture.rerunBody ?? fixture.readChecks(fixture.board));
    }
    if (req.method === 'GET' && req.url === '/api/evidence/' + oldSource.id) return send(200, oldSource);
    send(404, { schemaVersion: 1, error: '합성 경로 없음' });
  });
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(join(temp, 'qa-report-open-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  t.after(async () => {
    try { await browser.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), temp.toLowerCase());
      await rm(scratch, { recursive: true, maxRetries: 4, retryDelay: 100 });
    }
  });
  await stack.prepare();
  upstream.listen(stack.ports.backend, '127.0.0.1');
  await once(upstream, 'listening');
  await stack.start('frontend');
  const environment = await browser.open();
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  const page = browser.page;

  async function open() {
    const pr = fixture.report.prNumber;
    const expected = ['GET /api/prs', `GET /api/prs/${pr}/handoff?include=checks`];
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + pr + '&view=handoff' });
    await page.waitFor(() => !!document.querySelector('#view dl'));
    assert.deepEqual(requests, fixture.noHeader ? [...expected, 'GET /api/prs/' + pr] : expected);
    await page.tabTo('#rerun');
  }
  async function feedback() {
    return page.waitFor(() => {
      const status = document.querySelector('#rerun-feedback'), button = document.querySelector('#rerun');
      if (button.hasAttribute('aria-disabled') || !status.textContent || !document.querySelector('#view dl')) return false;
      return { message: status.innerText, role: status.getAttribute('role'), disabled: button.disabled,
        focus: document.activeElement === status.querySelector('a') ? 'refresh' : document.activeElement.id };
    });
  }
  function expectPosts(...shas) {
    assert.deepEqual(posts, shas.map(sha => ({ type: 'application/json', raw: JSON.stringify({ expectedHeadSha: sha }) })));
  }
  function pauseNextBoard() {
    const gate = { started: Promise.withResolvers(), release: Promise.withResolvers(), closed: Promise.withResolvers() };
    fixture.pauseBoard = gate;
    return gate;
  }

  async function expectPreflightFailure(expected) {
    await page.key('Space');
    const result = await feedback();
    assert.ok(result.message.includes('재실행 요청을 보내지 않았습니다.') && result.message.includes(expected), result.message);
    assert.deepEqual([result.role, result.focus], ['status', 'rerun']);
    assert.equal(await page.evaluate(() => document.querySelector('#rerun-feedback a').getAttribute('href')), '/?pr=42&view=handoff');
    assert.deepEqual(requests, [...firstRequests, overviewGet]);
    expectPosts();
  }

  await t.test('이력 8건과 2,052건의 첫 화면 전송량, 직접 연 이력의 이전 SHA 원본', async () => {
    for (const count of [8, 2052]) {
      reset();
      for (let index = fixture.board.history.length; index < count; index++) {
        fixture.board.history.push({ ...oldEvent, checkId: 'previous-check', attempt: index, eventId: 'event-old-' + index,
          status: 'pending', evidenceId: null });
      }
      await open();
      const sizes = await page.evaluate(() => performance.getEntriesByType('resource')
        .filter(entry => entry.initiatorType === 'fetch').map(entry => [new URL(entry.name).pathname, entry.decodedBodySize]));
      assert.deepEqual(sizes, [
        ['/api/prs', Buffer.byteLength(JSON.stringify({ schemaVersion: 1, prs: [fixture.board.pr] }))],
        [boardPath + '/handoff', Buffer.byteLength(JSON.stringify({ schemaVersion: 1, report: fixture.report, checks: fixture.board.checks }))],
      ]);
      t.diagnostic('PR ' + number + ' 이력 ' + count + '건 · 목록 ' + sizes[0][1] + 'B · 상세 보고서 ' + sizes[1][1] + 'B · 보드 GET 0회');
    }
    const captureDir = process.env.QA_REPORT_OPEN_CAPTURE_DIR;
    if (captureDir) {
      await mkdir(captureDir, { recursive: true });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.capture(join(captureDir, 'report-open.png'));
    }
    await page.tabTo('#history-nav');
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('#view')?.innerText.includes('수신 이벤트 2052건'));
    assert.deepEqual(requests, [...firstRequests, 'GET /api/prs', boardGet]);
    const link = '#view a[data-evidence-id="' + oldSource.id + '"]';
    await page.tabTo(link);
    await page.key('Enter');
    const facts = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message') &&
      Object.fromEntries([...document.querySelectorAll('dialog dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
    assert.deepEqual([facts.PR, facts.SHA, facts['검사']], ['#' + number, oldSource.headSha, oldSource.checkId]);
    assert.equal(requests.at(-1), 'GET /api/evidence/' + oldSource.id);
    await page.key('Escape');
    await page.waitFor(selector => !document.querySelector('dialog').open && document.activeElement.matches(selector), link);
  });

  await t.test('보고서 이후 도착한 관찰과 클릭 후 도착한 관찰을 구분하고 연타·반복을 처리', async () => {
    reset();
    await open();
    const late = { ...oldEvent, attempt: 3, status: 'pending', evidenceId: null, eventId: 'event-collected-before-click' };
    fixture.board.history.push(late);
    fixture.after.history.push(late);
    const gate = pauseNextBoard();
    try {
      await page.key('Space');
      await within(gate.started.promise, 5000, '재실행 전 보드 조회 대기');
      await page.key('Space');
      assert.deepEqual(requests, [...firstRequests, overviewGet]);
      assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.querySelector('#rerun').getAttribute('aria-disabled'),
        document.querySelector('#rerun-feedback').innerText]), ['rerun', 'true', '재실행 전 대상과 이력을 확인하는 중입니다.']);
    } finally { gate.release.resolve(); }
    assert.deepEqual(await feedback(), { message: '재실행 직전 조회 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 10건입니다.',
      role: 'status', disabled: false, focus: 'rerun' });
    assert.deepEqual(requests, [...firstRequests, overviewGet, rerunPost, reportGet]);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#review-state').innerText, document.querySelector('#reviewed-at').dateTime]),
      ['검토 가능', samples.after.reviewedAt]);
    const start = requests.length;
    await page.key('Space');
    assert.match((await feedback()).message, /^이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 10건/);
    assert.deepEqual(requests.slice(start), [rerunPost, reportGet]);
    expectPosts(samples.initial.pr.headSha, samples.initial.pr.headSha);
  });

  const { raw, board: recorded } = await readRecordedPr48Board();
  const pr48Report = { schemaVersion: 1, prNumber: recorded.pr.number, headSha: recorded.pr.headSha,
    generatedAt: recorded.reviewedAt, reviewState: recorded.reviewState, scope: recorded.checks.map(row => row.checkId),
    unverified: ['keyboard'], evidence: recorded.checks.map(row => ({ id: row.evidenceId, sourceUrl: row.sourceUrl })),
    summaryMode: 'unavailable', summary: null };
  for (const [shape, readChecks, expectedBytes] of [
    ['CheckOverview', checkOverviewFixture, 38213], ['이전 Board', board => board === recorded ? raw : board, 488853],
  ]) {
    await t.test('PR 48 보고서에서 ' + shape + '의 2,052개 ID를 대조하고 다음 클릭의 기준으로 사용', async () => {
      reset({ board: recorded, report: pr48Report, after: recorded, afterReport: pr48Report, readChecks });
      assert.equal(recorded.history.length, 2052);
      assert.equal(recorded.history.filter(event => event.headSha === recorded.pr.headSha).length, 4);
      await open();
      const start = requests.length;
      await page.key('Space');
      assert.equal((await feedback()).message, '재실행 직전 조회 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 2,052건입니다.');
      expectPosts(recorded.pr.headSha);
      const paths = ['/api/prs/48?include=checks', '/api/demo/prs/48/rerun?include=checks', '/api/prs/48/handoff?include=checks'];
      assert.deepEqual(requests.slice(start), ['GET ' + paths[0], 'POST ' + paths[1], 'GET ' + paths[2]]);
      const screen = await page.evaluate(() => ({
        sizes: performance.getEntriesByType('resource').filter(entry => entry.initiatorType === 'fetch').map(entry => {
          const url = new URL(entry.name);
          return [url.pathname + url.search, entry.decodedBodySize];
        }),
        target: [document.querySelector('#pr-number').textContent, document.querySelector('#head-sha').textContent,
          document.querySelector('#review-state').textContent, document.querySelector('#reviewed-at').dateTime],
        sources: [...document.querySelectorAll('#view tbody a')].map(link => link.getAttribute('href')),
      }));
      assert.deepEqual(screen.sizes.map(([path]) => path), ['/api/prs', paths[2], ...paths]);
      assert.deepEqual(screen.sizes.slice(start, start + 2), [[paths[0], expectedBytes], [paths[1], expectedBytes]]);
      assert.deepEqual(screen.target, ['PR #48', recorded.pr.headSha, '검토 가능', recorded.reviewedAt]);
      assert.deepEqual(screen.sources, recorded.checks.map(row => row.sourceUrl));
      t.diagnostic('PR 48 ' + shape + ' 비교 GET과 조건부 POST 응답 각 ' + expectedBytes + 'B · 현재 SHA 4건과 이전 SHA 2,048건');

      const previousShaEvent = { ...recorded.history[0], eventId: 'event-collected-for-previous-sha', sequence: 3 };
      fixture.after = { ...recorded, history: [...recorded.history, previousShaEvent] };
      const secondClick = requests.length;
      await page.key('Space');
      assert.equal((await feedback()).message, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 2,053건입니다.');
      assert.deepEqual(requests.slice(secondClick), ['POST ' + paths[1], 'GET ' + paths[2]]);
      expectPosts(recorded.pr.headSha, recorded.pr.headSha);
    });
  }

  for (const noHeader of [false, true]) {
    await t.test('이전 일반 보고서의 기준 시각 헤더 ' + (noHeader ? '없음' : '있음') + '과 재실행 비교 기준', async () => {
      reset({ plain: true, noHeader, readChecks: board => board });
      await open();
      const start = requests.length;
      await page.key('Space');
      const { message } = await feedback();
      assert.equal(message, (noHeader ? '이전 화면 이후' : '재실행 직전 조회 이후') + ' 검사 이벤트 1건이 새로 보입니다. 현재 이력 9건입니다.');
      assert.deepEqual(requests.slice(start), noHeader ? [rerunPost, reportGet, boardGet] : [overviewGet, rerunPost, reportGet]);
      expectPosts(samples.initial.pr.headSha);
    });
  }

  for (const [shape, readChecks] of [['CheckOverview', checkOverviewFixture], ['이전 Board', board => board]]) {
    await t.test('비어 있는 ' + shape + ' 직전 조회와 재실행 응답은 신규 없음·이력 0건', async () => {
      reset({ readChecks });
      changeTarget(fixture);
      fixture.board.history = [];
      await open();
      await page.key('Space');
      assert.equal((await feedback()).message, '재실행 직전 조회 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 0건입니다.');
      assert.deepEqual(requests, [...firstRequests, overviewGet, rerunPost, reportGet]);
      expectPosts(otherSha);
    });
  }

  for (const concurrent of [false, true]) {
    await t.test((concurrent ? '조회와 POST 사이' : '클릭 전') + '의 SHA 변경, 새 화면에서 다시 누르기', async () => {
      reset();
      await open();
      if (concurrent) fixture.changeBeforePost = true;
      else changeTarget(fixture);
      await page.key('Space');
      const result = await feedback();
      assert.deepEqual([result.role, result.disabled, result.focus], ['status', true, 'refresh']);
      assert.ok(result.message.includes(concurrent ? '이번 재실행이 적용되지 않았습니다.' : '재실행 요청을 보내지 않았습니다.'));
      await page.evaluate(() => document.querySelector('#rerun').click());
      assert.deepEqual(requests, [...firstRequests, overviewGet, ...(concurrent ? [rerunPost] : [])]);
      expectPosts(...(concurrent ? [samples.initial.pr.headSha] : []));
      assert.equal(await page.evaluate(() => document.querySelector('#head-sha').textContent), samples.initial.pr.headSha);
      assert.equal(fixture.board.history.length, 8);
      fixture.changeBeforePost = false;
      const start = requests.length;
      await page.key('Enter');
      await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha && !!document.querySelector('#view dl'), otherSha);
      await page.tabTo('#rerun');
      await page.key('Space');
      assert.match((await feedback()).message, /^재실행 직전 조회 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 8건/);
      assert.deepEqual(requests.slice(start), [...firstRequests, overviewGet, rerunPost, reportGet]);
      expectPosts(...(concurrent ? [samples.initial.pr.headSha, otherSha] : [otherSha]));
    });
  }

  for (const [label, change, expected] of [
    ['보드 503', f => { f.boardStatus = 503; }, '503'],
    ['JSON 형식 오류', f => { f.readChecks = () => Buffer.from('{'); }, 'JSON 응답'],
    ['지원하지 않는 응답 버전', f => { f.readChecks = () => ({ schemaVersion: 2 }); }, 'v1 응답'],
    ['다른 PR', f => { f.board.pr.number++; }, 'PR 또는 대상 SHA'],
    ['전체 SHA 누락', f => { delete f.board.pr.headSha; }, 'PR 또는 대상 SHA'],
    ['이력 식별자 중복', f => { f.board.history.push(f.board.history[0]); }, '식별자'],
  ]) {
    await t.test('재실행 전 ' + label + '에서 POST 없이 보드 복구 제공', async () => {
      reset();
      await open();
      change(fixture);
      await expectPreflightFailure(expected);
    });
  }

  for (const [label, shape, change, expected] of [
    ['개요의 ID 배열 누락', checkOverviewFixture, data => { delete data.historyEventIds; }, '보드 응답'],
    ['개요의 ID 배열 형식', checkOverviewFixture, data => { data.historyEventIds = null; }, '이력을 읽을 수 없습니다'],
    ['개요의 잘못된 ID', checkOverviewFixture, data => { data.historyEventIds[0] = ' '; }, '식별자'],
    ['개요와 전체 이력 혼합', checkOverviewFixture, data => { data.history = []; }, '보드 응답'],
    ['개요의 검사행 누락', checkOverviewFixture, data => { delete data.checks; }, '보드 응답'],
    ['이전 Board의 다른 PR 이벤트', structuredClone, data => { data.history[0].prNumber++; }, '식별자'],
    ['이전 Board의 ID 누락', structuredClone, data => { delete data.history[0].eventId; }, '식별자'],
    ['이전 Board의 중복 ID', structuredClone, data => { data.history.push(data.history[0]); }, '식별자'],
    ['이전 Board의 이력 누락', structuredClone, data => { delete data.history; }, '보드 응답'],
  ]) {
    await t.test('재실행 전 ' + label + '에서 POST 0회', async () => {
      reset({ readChecks: board => {
        const data = shape(board);
        change(data);
        return data;
      } });
      await open();
      await expectPreflightFailure(expected);
    });
  }

  await t.test('조건을 모르는 이전 서버의 400과 빈 본문 재전송 0회', async () => {
    reset({ plain: true, postStatus: 400 });
    await open();
    await page.key('Space');
    assert.match((await feedback()).message, /재실행 결과 미확인.*HTTP 400/);
    assert.deepEqual(requests, [...firstRequests, overviewGet, rerunPost]);
    expectPosts(samples.initial.pr.headSha);
  });

  await t.test('재실행 응답의 SHA가 다르면 원래 보고서와 복구 링크 유지', async () => {
    reset();
    await open();
    fixture.after.pr.headSha = otherSha;
    await page.key('Space');
    assert.match((await feedback()).message, /재실행 결과 미확인.*대상 SHA/);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#head-sha').textContent,
      document.querySelector('#reviewed-at').dateTime, document.querySelector('#rerun-feedback a').getAttribute('href')]),
    [samples.initial.pr.headSha, samples.initial.reviewedAt, '/?pr=42&view=handoff']);
    assert.deepEqual(requests, [...firstRequests, overviewGet, rerunPost]);
    expectPosts(samples.initial.pr.headSha);
  });

  await t.test('재실행 응답에 이력 행과 ID가 섞이면 원래 보고서 유지, 추가 POST와 보고서 조회 0회', async () => {
    reset({ rerunBody: { ...samples.after, historyEventIds: [] } });
    await open();
    await page.key('Space');
    assert.match((await feedback()).message, /재실행 결과 미확인.*보드 응답/);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#review-state').innerText,
      document.querySelector('#reviewed-at').dateTime, document.querySelector('#rerun-feedback a').getAttribute('href')]),
    ['검토 보류', samples.initial.reviewedAt, '/?pr=42&view=handoff']);
    assert.deepEqual(requests, [...firstRequests, overviewGet, rerunPost]);
    expectPosts(samples.initial.pr.headSha);
  });

  await t.test('재실행 전 보드 조회 중 이력 탭으로 이동하면 조회가 취소되고 POST는 0회', async () => {
    reset();
    await open();
    const gate = pauseNextBoard();
    try {
      await page.key('Space');
      await within(gate.started.promise, 5000, '재실행 전 보드 조회 대기');
      await page.click('#history-nav');
      assert.equal(await within(gate.closed.promise, 5000, '보드 조회 중단 대기'), false);
    } finally { gate.release.resolve(); }
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '재실행 이력');
    assert.deepEqual(requests, [...firstRequests, overviewGet, 'GET /api/prs', boardGet]);
    expectPosts();
  });
});
