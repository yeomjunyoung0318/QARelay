import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct, within } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { readFixtureRounds } from './fixture-backend.mjs';

const { initial, after } = await readFixtureRounds();
const empty = {
  ...initial,
  pr: { ...initial.pr, number: 44, title: '재실행 이벤트가 없는 PR', requiredChecks: ['contracts'] },
  checks: [{ checkId: 'contracts', required: true, status: 'not_run', reason: 'missing_event',
    attempt: null, evidenceId: null, sourceUrl: null }],
  history: [],
};

test('Windows 브라우저의 로컬 재실행 알림', async t => {
  const parent = await realpath(tmpdir());
  const scratch = await mkdtemp(join(parent, 'qa-rerun-'));
  const source = fileURLToPath(new URL('../../', import.meta.url));
  const stack = new LocalProduct({ scratch, source }, 'frontend');
  const browser = new WindowsBrowser(stack);
  let displayed, reply, pausePost;
  const requests = [];
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    const number = displayed.pr.number;
    let status = 200, body;
    if (req.method === 'GET' && req.url === '/api/prs') body = { schemaVersion: 1, prs: [displayed.pr] };
    else if (req.method === 'GET' && req.url === '/api/prs/' + number) body = displayed;
    else if (req.method === 'POST' && req.url === '/api/demo/prs/' + number + '/rerun') {
      ({ status, body } = reply);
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
    res.end(JSON.stringify(body));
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

  async function openBoard(board) {
    displayed = board;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + board.pr.number });
    await page.waitFor(n => !document.querySelector('#board')?.hidden &&
      document.querySelector('#pr-number')?.textContent === 'PR #' + n, board.pr.number);
    await page.tabTo('#rerun');
  }

  async function pressRerun(body, status = 200) {
    reply = { status, body };
    const start = requests.length;
    await pressSpace();
    const result = await page.waitFor(() => {
      const feedback = document.querySelector('#rerun-feedback');
      if (!feedback.textContent || document.querySelector('#rerun').hasAttribute('aria-disabled')) return false;
      return { message: feedback.innerText, role: feedback.getAttribute('role'), live: feedback.getAttribute('aria-live'),
        focused: document.activeElement.id, link: feedback.querySelector('a')?.getAttribute('href'),
        state: document.querySelector('#review-state').textContent, sha: document.querySelector('#head-sha').textContent };
    });
    assert.deepEqual(requests.slice(start), ['POST /api/demo/prs/' + displayed.pr.number + '/rerun']);
    assert.equal(result.focused, 'rerun');
    assert.equal(result.role, 'status');
    assert.equal(result.live, 'polite');
    return result;
  }

  async function pressSpace() {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    }
  }

  await t.test('첫 재실행과 반복은 각각 신규 1건·0건, 현재 이력 9건', async () => {
    await openBoard(initial);
    const first = await pressRerun(after);
    assert.equal(first.message, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 9건입니다.');
    assert.equal(first.state, '검토 가능');
    const repeated = await pressRerun({ ...after, history: after.history.toReversed() });
    assert.equal(repeated.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 9건입니다.');
  });

  await t.test('빈 PR은 신규 없음과 이력 0건', async () => {
    await openBoard(empty);
    const feedback = await pressRerun(empty);
    assert.equal(feedback.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 0건입니다.');
    assert.equal(feedback.state, '검토 보류');
  });

  await t.test('다른 경로로 도착한 이전 SHA의 이벤트도 화면 사이의 차이에 포함', async () => {
    await openBoard(initial);
    const concurrent = { ...initial.history[0], eventId: 'event-parallel', sequence: 2 };
    const updated = { ...after, history: [concurrent, ...after.history.toReversed()] };
    const feedback = await pressRerun(updated);
    assert.equal(feedback.message, '이전 화면 이후 검사 이벤트 2건이 새로 보입니다. 현재 이력 10건입니다.');
  });

  for (const [name, change] of [
    ['다른 PR', board => { board.pr.number++; }],
    ['다른 대상 SHA', board => { board.pr.headSha = 'f'.repeat(40); }],
    ['이력 누락', board => { delete board.history; }],
    ['이벤트 ID 누락', board => { delete board.history[0].eventId; }],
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

  await t.test('직전 화면 이력의 식별자도 대조해야 새 건수를 알릴 수 있음', async () => {
    const invalid = structuredClone(initial);
    invalid.history[0].eventId = '';
    await openBoard(invalid);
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
    try {
      await pressSpace();
      await within(gate.started.promise, 5000, 'POST 수신 시간 초과');
      await pressSpace();
      assert.equal(await page.evaluate(() => document.querySelector('#rerun').getAttribute('aria-disabled')), 'true');
      await page.click('#history-nav');
      assert.equal(await within(gate.closed.promise, 5000, 'POST 중단 시간 초과'), false);
    } finally { gate.release.resolve(); pausePost = undefined; }
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '재실행 이력');
    assert.equal(await page.evaluate(() => document.querySelector('#rerun-feedback').textContent), '');
    assert.deepEqual(requests.slice(start), ['POST /api/demo/prs/42/rerun', 'GET /api/prs', 'GET /api/prs/42']);
  });
});
