import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct, within } from '../../tests/e2e/local-product.mjs';
import { fixture as targetEvents } from '../../tests/e2e/pr-target-state.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { testChecksFirst } from './checks-first-cases.mjs';
import { checkOverviewFixture, readFixtureRounds } from './fixture-backend.mjs';

const { initial, after } = await readFixtureRounds();
const empty = {
  ...initial,
  pr: { ...initial.pr, number: 44, title: '재실행 이벤트가 없는 PR', requiredChecks: ['contracts'] },
  checks: [{ checkId: 'contracts', required: true, status: 'not_run', reason: 'missing_event',
    attempt: null, evidenceId: null, sourceUrl: null }],
  history: [],
};

function targetBoards() {
  const { a, bFirst, lateA, bSecond, bRerun } = targetEvents('a1'.repeat(20), 'b2'.repeat(20));
  const history = [a, bFirst, lateA, bSecond, bRerun].map(pair => pair.event);
  function board(current, count, reviewState) {
    const checks = current.map(({ source }) => ({ checkId: source.checkId, required: true, status: source.status,
      reason: 'observed', attempt: source.attempt, evidenceId: source.id, sourceUrl: '/api/evidence/' + source.id }));
    const latest = current.at(-1).source;
    return { schemaVersion: 1, pr: { number: latest.prNumber, title: '재실행할 대상 커밋 확인',
      headSha: latest.headSha, requiredChecks: checks.map(row => row.checkId) },
      history: history.slice(0, count), checks, reviewedAt: latest.observedAt, reviewState };
  }
  return { a: board([a], 1, 'reviewable'), b: board([bFirst, bSecond], 4, 'reviewable'),
    rerun: board([bFirst, bRerun], 5, 'on_hold') };
}

test('Windows 브라우저의 로컬 재실행 알림', async t => {
  const parent = await realpath(tmpdir());
  const scratch = await mkdtemp(join(parent, 'qa-rerun-'));
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const stack = new LocalProduct({ scratch, source }, 'frontend');
  const browser = new WindowsBrowser(stack);
  let displayed, reply, pausePost, checksReply;
  const requests = [];
  const originals = new Map();
  const upstreamPosts = [];
  const browserPosts = new Map();
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    const number = displayed.pr.number;
    const rerunPath = '/api/demo/prs/' + number + '/rerun';
    let status = 200, body;
    if (req.method === 'GET' && req.url === '/api/prs') body = { schemaVersion: 1, prs: [displayed.pr] };
    else if (req.method === 'GET' && req.url === '/api/prs/' + number + '?include=checks') body = checksReply(displayed);
    else if (req.method === 'GET' && req.url === '/api/prs/' + number) body = displayed;
    else if (req.method === 'GET' && originals.has(req.url)) body = originals.get(req.url);
    else if (req.method === 'POST' && [rerunPath, rerunPath + '?include=checks'].includes(req.url)) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const post = { path: req.url, type: req.headers['content-type'], body: Buffer.concat(chunks).toString('utf8') };
      upstreamPosts.push(post);
      const answer = typeof reply === 'function' ? reply(post) : reply;
      if (answer.disconnect) { res.destroy(); return; }
      ({ status, body } = answer);
      if (pausePost) {
        const gate = pausePost;
        res.once('close', () => gate.closed.resolve(res.writableEnded));
        gate.started.resolve();
        await gate.release.promise;
        if (res.destroyed) return;
      }
    } else {
      status = 404;
      body = { schemaVersion: 1, error: '합성 자료 없음' };
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });

  t.after(async () => {
    try { await browser.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), parent.toLowerCase());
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
  await page.send('Network.enable');
  page.events.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.origin !== stack.origin.frontend) return;
    const type = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    browserPosts.set(requestId, { path: url.pathname + url.search, type, body: request.postData });
  });
  page.events.on('Network.responseReceived', ({ requestId, response }) => {
    const post = browserPosts.get(requestId);
    if (post) post.status = response.status;
  });

  async function visitBoard(board, view, readChecks) {
    displayed = board;
    checksReply = readChecks;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    const start = requests.length;
    const url = new URL('/', stack.origin.frontend);
    url.searchParams.set('pr', board.pr.number);
    if (view !== 'checks') url.searchParams.set('view', view);
    await page.send('Page.navigate', { url: url.href });
    return start;
  }

  async function openBoard(board, view = 'checks', readChecks = checkOverviewFixture) {
    const start = await visitBoard(board, view, readChecks);
    await page.waitFor(n => !document.querySelector('#board')?.hidden &&
      document.querySelector('#pr-number')?.textContent === 'PR #' + n, board.pr.number);
    assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET /api/prs/' + board.pr.number + (view === 'checks' ? '?include=checks' : '')]);
    await page.tabTo('#rerun');
  }

  function postCounts() {
    return { upstream: upstreamPosts.length, browser: browserPosts.size };
  }

  function expectedPostPath(number, view) {
    return '/api/demo/prs/' + number + '/rerun' + (view === 'history' ? '' : '?include=checks');
  }

  function expectPost(start, number, sha, status, view = 'checks') {
    const expected = { path: expectedPostPath(number, view), type: 'application/json',
      body: JSON.stringify({ expectedHeadSha: sha }) };
    assert.deepEqual(upstreamPosts.slice(start.upstream), [expected]);
    assert.deepEqual([...browserPosts.values()].slice(start.browser), [status === undefined ? expected : { ...expected, status }]);
  }

  async function pressRerun(body, status = 200, view = 'checks') {
    reply = typeof body === 'function' ? body : { status, body };
    const start = requests.length;
    const postStart = postCounts();
    const sha = await page.evaluate(() => document.querySelector('#head-sha').textContent);
    await pressSpace();
    const result = await page.waitFor(() => {
      const feedback = document.querySelector('#rerun-feedback');
      if (!feedback.textContent || document.querySelector('#rerun').hasAttribute('aria-disabled')) return false;
      const link = feedback.querySelector('a');
      return { message: feedback.innerText, role: feedback.getAttribute('role'), live: feedback.getAttribute('aria-live'),
        focused: document.activeElement === link ? 'refresh' : document.activeElement.id, link: link?.getAttribute('href'),
        disabled: document.querySelector('#rerun').disabled,
        state: document.querySelector('#review-state').textContent, sha: document.querySelector('#head-sha').textContent };
    });
    assert.deepEqual(requests.slice(start), ['POST ' + expectedPostPath(displayed.pr.number, view)]);
    expectPost(postStart, displayed.pr.number, sha, status, view);
    assert.equal(result.disabled, status === 412);
    assert.equal(result.focused, status === 412 ? 'refresh' : 'rerun');
    assert.equal(result.role, 'status');
    assert.equal(result.live, 'polite');
    return result;
  }

  async function pressSpace() {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    }
  }

  await testChecksFirst(t, { page, openBoard, visitBoard, pressRerun, requests, originals });

  await t.test('첫 재실행과 반복은 각각 신규 1건·0건, 현재 이력 9건', async () => {
    await openBoard(initial);
    const first = await pressRerun(checkOverviewFixture(after));
    assert.equal(first.message, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 9건입니다.');
    assert.equal(first.state, '검토 가능');
    const repeated = await pressRerun(checkOverviewFixture({ ...after, history: after.history.toReversed() }));
    assert.equal(repeated.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 9건입니다.');
  });

  await t.test('빈 PR은 신규 없음과 이력 0건', async () => {
    for (const [view, read] of [['checks', checkOverviewFixture], ['checks', board => board], ['history', board => board]]) {
      await openBoard(empty, view, read);
      const feedback = await pressRerun(read(empty), 200, view);
      assert.equal(feedback.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 0건입니다.');
      assert.equal(feedback.state, '검토 보류');
    }
  });

  await t.test('결제 재실행이 통과해도 필수 키보드 건너뜀과 백엔드 검토 보류를 유지', async () => {
    const rounds = await readFixtureRounds({ requiredSkip: true });
    await openBoard(rounds.initial);
    const result = await pressRerun(checkOverviewFixture(rounds.after));
    assert.equal(result.state, '검토 보류');
    const rows = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#view tbody tr')].map(row =>
      [row.cells[0].firstElementChild.textContent, [row.cells[0].lastElementChild.textContent, row.querySelector('.badge').textContent]])));
    assert.deepEqual([rows['checkout-flow'], rows.accessibility, rows['report-format']], [['필수', '통과'], ['필수', '건너뜀'], ['선택', '실패']]);
  });

  await t.test('PR 50의 오래 열린 A는 412, B를 확인한 뒤에만 B의 재실행 적용', async () => {
    const target = targetBoards();
    await openBoard(target.a, 'history');
    displayed = target.b;
    const start = requests.length;
    const postStart = postCounts();
    const respond = post => {
      // 기존 클라이언트의 빈 POST도 받아들이는 백엔드에서 A 클릭이 B를 바꾸는지 확인한다.
      const expected = JSON.parse(post.body || '{}').expectedHeadSha;
      if (expected !== undefined && expected !== displayed.pr.headSha) {
        return { status: 412, body: { schemaVersion: 1, error: '합성 대상 불일치' } };
      }
      displayed = target.rerun;
      return { status: 200, body: displayed };
    };
    const stale = await pressRerun(respond, 412, 'history');
    assert.match(stale.message, /대상 커밋이 변경되어 이번 재실행이 적용되지 않았습니다/);
    assert.doesNotMatch(stale.message, /미확인|\d+건/);
    assert.deepEqual([stale.sha, stale.state, stale.link], [target.a.pr.headSha, '검토 가능', '/?pr=50&view=history']);
    assert.deepEqual([displayed.pr.headSha, displayed.reviewState, displayed.history.length],
      [target.b.pr.headSha, 'reviewable', 4]);
    const { root } = await page.send('DOM.getDocument');
    for (const [selector, role, state, value] of [
      ['#rerun', 'button', 'disabled', true],
      ['#rerun-feedback', 'status', 'live', 'polite'],
      ['#rerun-feedback a', 'link', 'focused', true],
    ]) {
      const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { nodes: [control] } = await page.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
      assert.equal(control.role.value, role);
      assert.equal(control.properties.find(property => property.name === state)?.value.value, value);
      if (role === 'link') assert.equal(control.name.value, '현재 보드 다시 조회');
    }
    const captureDir = process.env.QA_RERUN_CAPTURE_DIR;
    if (captureDir) {
      await mkdir(captureDir, { recursive: true });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      await page.capture(join(captureDir, 'target-changed.png'));
    }
    await page.evaluate(() => document.querySelector('#rerun').click());
    await page.key('Enter');
    await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha &&
      document.querySelector('#view-title')?.textContent === '재실행 이력', target.b.pr.headSha);
    assert.deepEqual(requests.slice(start), ['POST /api/demo/prs/50/rerun', 'GET /api/prs', 'GET /api/prs/50']);
    expectPost(postStart, 50, target.a.pr.headSha, 412, 'history');
    assert.ok(await page.evaluate(() => !document.querySelector('#rerun').disabled &&
      document.querySelector('#rerun-feedback').textContent === '' && document.querySelector('#view').innerText.includes('수신 이벤트 4건')));
    await page.tabTo('#rerun');
    const applied = await pressRerun(respond, 200, 'history');
    assert.equal(applied.message, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 5건입니다.');
    assert.deepEqual([applied.sha, applied.state], [target.b.pr.headSha, '검토 보류']);
    const duplicate = await pressRerun(respond, 200, 'history');
    assert.equal(duplicate.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 5건입니다.');
  });

  for (const [name, reply, status] of [
    ['조건부 요청을 모르는 서버', { schemaVersion: 1, error: '요청 본문 형식 오류' }, 400],
    ['응답 전 백엔드 연결 종료', () => ({ disconnect: true }), 502],
  ]) {
    await t.test(name + '에서 결과 미확인과 링크를 표시하고 조건부 POST 한 번으로 종료', async () => {
      await openBoard(initial);
      const result = await pressRerun(reply, status);
      assert.match(result.message, /재실행 결과 미확인/);
      assert.ok(result.message.includes('HTTP ' + status));
      assert.doesNotMatch(result.message, /적용되지 않았습니다|\d+건/);
      assert.equal(result.link, '/?pr=42');
      assert.equal(result.sha, initial.pr.headSha);
    });
  }

  await t.test('브라우저 연결 실패 시 전송을 시도한 조건부 POST 한 번과 결과 미확인', async () => {
    await openBoard(initial);
    const start = browserPosts.size;
    const receivedBefore = upstreamPosts.length;
    await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    try {
      await pressSpace();
      await page.waitFor(() => document.querySelector('#rerun-feedback').innerText.includes('서버에 연결할 수 없습니다.'));
      const state = await page.evaluate(() => {
        const feedback = document.querySelector('#rerun-feedback');
        return [feedback.getAttribute('role'), feedback.firstChild.textContent.trim(), feedback.querySelector('a').getAttribute('href'),
          document.activeElement.id, document.querySelector('#rerun').disabled];
      });
      assert.deepEqual(state, ['status', '재실행 결과 미확인 · 서버에 연결할 수 없습니다.', '/?pr=42', 'rerun', false]);
      assert.deepEqual([...browserPosts.values()].slice(start), [{ path: '/api/demo/prs/42/rerun?include=checks', type: 'application/json',
        body: JSON.stringify({ expectedHeadSha: initial.pr.headSha }) }]);
      assert.equal(upstreamPosts.length, receivedBefore);
    } finally {
      await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
  });

  await t.test('412를 기다리는 동안 옮긴 초점은 그대로 유지', async () => {
    await openBoard(initial);
    const gate = { started: Promise.withResolvers(), release: Promise.withResolvers(), closed: Promise.withResolvers() };
    pausePost = gate;
    reply = { status: 412, body: { schemaVersion: 1, error: '합성 대상 불일치' } };
    const start = postCounts();
    try {
      await pressSpace();
      await within(gate.started.promise, 5000, '조건부 POST 수신 시간 초과');
      await page.key('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'checks-nav');
      gate.release.resolve();
      await page.waitFor(() => document.querySelector('#rerun').disabled);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'checks-nav');
      expectPost(start, initial.pr.number, initial.pr.headSha, 412);
    } finally { gate.release.resolve(); pausePost = undefined; }
  });

  await t.test('축약·대문자 SHA가 표시되면 요청 전 현재 보드 확인 안내', async () => {
    for (const headSha of ['a1b2c3d', 'AB'.repeat(20)]) {
      await openBoard({ ...initial, pr: { ...initial.pr, headSha } });
      const start = requests.length;
      const posts = browserPosts.size;
      await pressSpace();
      await page.waitFor(() => document.querySelector('#rerun-feedback').innerText.includes('재실행 요청을 보내지 않았습니다.'));
      assert.ok(await page.evaluate(() => document.querySelector('#rerun').disabled &&
        document.activeElement.matches('#rerun-feedback a[href="/?pr=42"]')));
      assert.deepEqual(requests.slice(start), []);
      assert.equal(browserPosts.size, posts);
    }
  });

  await t.test('다른 경로로 도착한 이전 SHA의 이벤트도 화면 사이의 차이에 포함', async () => {
    await openBoard(initial);
    const concurrent = { ...initial.history[0], eventId: 'event-parallel', sequence: 2 };
    const updated = { ...after, history: [concurrent, ...after.history.toReversed()] };
    const feedback = await pressRerun(checkOverviewFixture(updated));
    assert.equal(feedback.message, '이전 화면 이후 검사 이벤트 2건이 새로 보입니다. 현재 이력 10건입니다.');
  });

  for (const [name, change] of [
    ['다른 PR', board => { board.pr.number++; }],
    ['다른 대상 SHA', board => { board.pr.headSha = 'f'.repeat(40); }],
    ['이력 누락', board => { delete board.history; }],
    ['이벤트 ID 누락', board => { delete board.history[0].eventId; }],
    ['직전 기준 이벤트 누락', board => { board.history[0].eventId = 'unseen-event'; }],
    ['중복 이벤트 ID', board => { board.history.push(board.history[0]); }],
    ['다른 PR의 이력', board => { board.history[0].prNumber++; }],
  ]) {
    await t.test(name + ' 응답에서 성공 건수를 지우고 보드 재조회 제공', async () => {
      await openBoard(initial);
      await pressRerun(after);
      const invalid = structuredClone(after);
      change(invalid);
      const feedback = await pressRerun(invalid);
      assert.match(feedback.message, /재실행 결과 미확인/);
      assert.doesNotMatch(feedback.message, /\d+건/);
      assert.equal(feedback.link, '/?pr=' + initial.pr.number);
      assert.equal(feedback.sha, initial.pr.headSha);
      assert.equal(feedback.state, '검토 가능');
    });
  }

  await t.test('이력 탭의 bare POST가 검사 개요를 받으면 직전 전체 이력과 복구 링크를 유지', async () => {
    await openBoard(initial, 'history');
    await pressRerun(after, 200, 'history');
    const feedback = await pressRerun(checkOverviewFixture(after), 200, 'history');
    assert.match(feedback.message, /재실행 결과 미확인/);
    assert.doesNotMatch(feedback.message, /\d+건/);
    assert.equal(feedback.link, '/?pr=42&view=history');
    assert.equal(feedback.state, '검토 가능');
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('수신 이벤트 9건')));
  });

  await t.test('직전 화면 이력의 식별자도 대조해야 새 건수를 알릴 수 있음', async () => {
    const invalid = structuredClone(initial);
    invalid.history[0].eventId = '';
    await openBoard(invalid, 'checks', board => board);
    const feedback = await pressRerun(after);
    assert.match(feedback.message, /식별자를 대조할 수 없습니다/);
    assert.doesNotMatch(feedback.message, /\d+건/);
    assert.equal(feedback.link, '/?pr=' + initial.pr.number);
  });

  await t.test('HTTP 오류 후 키보드로 현재 보드를 다시 조회', async () => {
    await openBoard(initial);
    await pressRerun(after);
    const feedback = await pressRerun({ schemaVersion: 1, error: '합성 장애' }, 503);
    assert.match(feedback.message, /재실행 결과 미확인.*503/);
    assert.doesNotMatch(feedback.message, /\d+건/);
    await page.key('Tab');
    assert.ok(await page.evaluate(() => document.activeElement.matches('#rerun-feedback a')));
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('#review-state')?.textContent === '검토 보류' &&
      document.querySelector('#rerun-feedback').textContent === '');
  });

  await t.test('응답 대기 중 연타는 POST 한 번, 화면 이동은 대기 요청 중단', async () => {
    await openBoard(initial);
    reply = { status: 200, body: after };
    const gate = { started: Promise.withResolvers(), release: Promise.withResolvers(), closed: Promise.withResolvers() };
    pausePost = gate;
    const start = requests.length;
    const postStart = postCounts();
    try {
      await pressSpace();
      await within(gate.started.promise, 5000, 'POST 수신 시간 초과');
      await pressSpace();
      const pending = await page.evaluate(() => {
        const button = document.querySelector('#rerun'), feedback = document.querySelector('#rerun-feedback');
        window.addEventListener('pagehide', () => sessionStorage.setItem('rerun-interrupted', feedback.innerText), { once: true });
        return [button.getAttribute('aria-disabled'), document.activeElement.id, feedback.getAttribute('role'), feedback.innerText];
      });
      assert.deepEqual(pending, ['true', 'rerun', 'status', '로컬 데모 재실행을 요청하는 중입니다.']);
      await page.click('#history-nav');
      assert.equal(await within(gate.closed.promise, 5000, 'POST 중단 시간 초과'), false);
    } finally { gate.release.resolve(); pausePost = undefined; }
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '재실행 이력');
    assert.equal(await page.evaluate(() => document.querySelector('#rerun-feedback').textContent), '');
    assert.match(await page.evaluate(() => sessionStorage.getItem('rerun-interrupted')), /재실행 결과 미확인.*요청이 중단됐습니다/);
    assert.deepEqual(requests.slice(start), ['POST /api/demo/prs/42/rerun?include=checks', 'GET /api/prs', 'GET /api/prs/42']);
    expectPost(postStart, initial.pr.number, initial.pr.headSha);
  });
});
