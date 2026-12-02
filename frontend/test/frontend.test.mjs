import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../transport/settings.mjs';
import { proxyApi } from '../transport/backend-proxy.mjs';
import { evidencePath } from '../src/api.mjs';
import { createFixtureBackend } from './fixture-backend.mjs';

let fixture;
let frontend;
let origin;

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  const stopped = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await stopped;
}

before(async () => {
  fixture = await createFixtureBackend({ noSummary: true, missingEvidence: 'ev-coverage' });
  const upstreamPort = await listen(fixture);
  const reservation = createServer();
  const port = await listen(reservation);
  await close(reservation);
  origin = 'http://127.0.0.1:' + port;
  frontend = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, QA_FRONTEND_PORT: String(port), QA_BACKEND_URL: 'http://127.0.0.1:' + upstreamPort },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  await Promise.race([
    once(frontend.stdout, 'data'),
    once(frontend, 'exit').then(([code]) => { throw new Error('프론트 시작 실패 ' + code); }),
  ]);
});

after(async () => {
  if (frontend && frontend.exitCode === null) {
    const stopped = once(frontend, 'exit');
    frontend.kill();
    await stopped;
  }
  if (fixture?.listening) await close(fixture);
});

test('기본 설정과 포트·상류 주소의 유효 범위', () => {
  assert.deepEqual(readSettings({}), { port: 4173, backendOrigin: 'http://127.0.0.1:4310' });
  for (const port of ['0', '65536', '4.5', '']) assert.throws(() => readSettings({ QA_FRONTEND_PORT: port }));
  assert.throws(() => readSettings({ QA_BACKEND_URL: 'file:///demo' }));
  assert.throws(() => readSettings({ QA_BACKEND_URL: 'http://localhost/api' }));
  assert.equal(readSettings({ QA_FRONTEND_PORT: '65535' }).port, 65535);
});

test('브라우저 진입점과 로컬 CSS·모듈, 자체 health', async () => {
  const page = await fetch(origin);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  const html = await page.text();
  assert.match(html, /lang="ko"/);
  const paths = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:css|mjs))"/g)].map(match => match[1]);
  assert.ok(paths.length >= 3);
  for (const path of paths) assert.equal((await fetch(origin + path)).status, 200, path);
  assert.equal((await fetch(origin + '/test/fixture-backend.mjs')).status, 404);
  assert.deepEqual(await (await fetch(origin + '/health')).json(), { status: 'ok' });
});

test('현재 계약의 PR, 7가지 검사 상태와 이전 SHA 이력', async () => {
  const { prs } = await (await fetch(origin + '/api/prs')).json();
  const board = await (await fetch(origin + '/api/prs/' + prs[0].number)).json();
  assert.deepEqual(board.pr, prs[0]);
  assert.equal(board.reviewState, 'on_hold');
  assert.equal(new Set(board.checks.map(row => row.status)).size, 7);
  assert.ok(board.history.some(event => event.headSha !== board.pr.headSha));
});

test('검사 조회는 계약 예제의 현재 행과 모든 ID를 반환하고 일반 조회는 전체 이력을 반환', async () => {
  const path = origin + '/api/prs/42';
  const expected = JSON.parse(await readFile(new URL('../../contracts/examples/check-overview.json', import.meta.url), 'utf8'));
  const overview = await (await fetch(path + '?include=checks')).json();
  assert.deepEqual(overview, expected);
  const board = await (await fetch(path)).json();
  assert.deepEqual(overview.historyEventIds, board.history.map(event => event.eventId));
  for (const query of ['?include=unknown', '?include=checks&include=checks']) {
    assert.deepEqual(await (await fetch(path + query)).json(), board);
  }
});

test('계약 원본 조회와 원본 소실 시 404 전파', async () => {
  const evidence = await (await fetch(origin + '/api/evidence/ev-checkout-blocked')).json();
  assert.equal(evidence.executed, false);
  assert.equal(evidence.status, 'environment_blocked');
  const missing = await fetch(origin + '/api/evidence/ev-coverage');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).schemaVersion, 1);
});

test('계약 형식에 속한 ID만 같은 출처 상대 경로로 연결', () => {
  assert.equal(evidencePath('ev-unit'), '/api/evidence/ev-unit');
  for (const id of [null, '', 'a/b', 'a b', 'https://example.invalid', 'a'.repeat(65)]) {
    assert.equal(evidencePath(id), null);
  }
});

test('요약 미제공일 때도 Handoff에 비 AI 메타데이터와 원본이 있다', async () => {
  const handoff = await (await fetch(origin + '/api/prs/42/handoff')).json();
  assert.equal(handoff.summaryMode, 'unavailable');
  assert.equal(handoff.summary, null);
  assert.equal(handoff.reviewState, 'on_hold');
  assert.equal(handoff.scope.length, 7);
  assert.equal(handoff.evidence.length, 7);
  const response = await fetch(origin + '/api/prs/42/handoff?include=checks');
  const board = await (await fetch(origin + '/api/prs/42')).json();
  assert.equal(response.headers.get('QA-Reviewed-At'), board.reviewedAt);
  assert.deepEqual(await response.json(), { schemaVersion: 1, report: handoff, checks: board.checks });
  for (const query of ['?include=other', '?include=checks&include=checks']) {
    assert.deepEqual(await (await fetch(origin + '/api/prs/42/handoff' + query)).json(), handoff);
  }
});

test('합성 백엔드는 두 POST 경로의 잘못된 조건과 다른 SHA를 거절하고 이전 보드를 유지', async () => {
  const board = await (await fetch(origin + '/api/prs/42')).json();
  for (const query of ['', '?include=checks']) {
    for (const [body, status] of [['[]', 400], ['{', 400], [JSON.stringify({ expectedHeadSha: 'f'.repeat(40) }), 412]]) {
      const result = await fetch(origin + '/api/demo/prs/42/rerun' + query, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body });
      assert.equal(result.status, status);
      assert.equal((await result.json()).schemaVersion, 1);
    }
  }
  assert.deepEqual(await (await fetch(origin + '/api/prs/42')).json(), board);
});

test('직접 호출자의 본문 생략·빈 JSON 객체 POST와 반복 조회 호환', async () => {
  const rerun = options => fetch(origin + '/api/demo/prs/42/rerun', { method: 'POST', ...options }).then(r => r.json());
  const first = await rerun();
  assert.equal(first.reviewState, 'reviewable');
  assert.equal(first.history.length, 9);
  assert.equal(first.checks.find(row => row.checkId === 'checkout-flow').attempt, 2);
  assert.deepEqual(await rerun(), first);
  assert.deepEqual(await rerun({ headers: { 'Content-Type': 'application/json' }, body: '{}' }), first);
  assert.deepEqual(await (await fetch(origin + '/api/prs/42')).json(), first);
});

test('조건부 POST는 include=checks 한 개에만 수집 후 검사 개요를 반환', async () => {
  const { prs } = await (await fetch(origin + '/api/prs')).json();
  const { number, headSha } = prs[0];
  const request = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedHeadSha: headSha }) };
  const path = origin + '/api/demo/prs/' + number + '/rerun';
  const overview = await (await fetch(path + '?include=checks', request)).json();
  const full = await (await fetch(path, request)).json();
  const { history, ...current } = full;
  assert.equal(history.length, 9);
  assert.deepEqual(overview, { ...current, historyEventIds: history.map(event => event.eventId) });
  for (const query of ['?include=other', '?include=checks&include=checks']) {
    assert.deepEqual(await (await fetch(path + query, request)).json(), full);
  }
});

test('일반 API 프록시가 경로·쿼리·UTF-8 JSON POST 본문과 상류 상태를 전달한다', async t => {
  const event = { schemaVersion: 1, note: '로컬 전달 확인' };
  const upstream = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      method: req.method, path: req.url, type: req.headers['content-type'], size: req.headers['content-length'],
      body: JSON.parse(Buffer.concat(parts).toString('utf8')),
    }));
  });
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));
  const proxy = createServer((req, res) => proxyApi(req, res, 'http://127.0.0.1:' + upstreamPort, req.url));
  const port = await listen(proxy);
  t.after(() => close(proxy));
  const path = '/api/events?fixture=1';
  const response = await fetch('http://127.0.0.1:' + port + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event),
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    method: 'POST', path, type: 'application/json', size: String(Buffer.byteLength(JSON.stringify(event))), body: event,
  });
});

test('실제 PR 조회에서 유효한 버전 00 traceparent만 백엔드에 전달한다', async () => {
  const traceId = '1234567890abcdef1234567890abcdef';
  const parentId = '0123456789abcdef';
  const prefix = `00-${traceId}-${parentId}`;
  const sampled = prefix + '-01';
  const cases = [
    ['샘플링', sampled, sampled],
    ['샘플링 안 함', prefix + '-00', prefix + '-00'],
    ['헤더 없음', undefined, undefined],
    ['다른 버전', `01-${traceId}-${parentId}-01`, undefined],
    ['trace ID 모두 0', `00-${'0'.repeat(32)}-${parentId}-01`, undefined],
    ['parent ID 모두 0', `00-${traceId}-${'0'.repeat(16)}-01`, undefined],
    ['대문자', sampled.toUpperCase(), undefined],
    ['짧은 trace ID', `00-${traceId.slice(1)}-${parentId}-01`, undefined],
    ['잘못된 플래그', prefix + '-0g', undefined],
    ['추가 필드', sampled + '-00', undefined],
    ['중복 값', sampled + ', ' + sampled, undefined],
  ];
  for (const [label, incoming, expected] of cases) {
    const headers = {
      authorization: 'synthetic', cookie: 'fixture=1', baggage: 'fixture=1',
      tracestate: 'fixture=1', 'x-fixture-only': 'synthetic',
    };
    if (incoming !== undefined) headers.traceparent = incoming;
    let received;
    fixture.once('request', request => { received = request.headers; });
    const response = await fetch(origin + '/api/prs', { headers });
    assert.equal(response.status, 200, label);
    assert.equal((await response.json()).prs[0].number, 42, label);
    assert.ok(received, label);
    assert.equal(received.traceparent, expected, label);
    for (const name of ['authorization', 'cookie', 'baggage', 'tracestate', 'x-fixture-only']) {
      assert.equal(received[name], undefined, label + ' · ' + name);
    }
  }
});

test('상류 중단 시 API 오류와 프론트 자체 health 분리', async () => {
  await close(fixture);
  const response = await fetch(origin + '/api/prs');
  assert.equal(response.status, 502);
  assert.equal((await response.json()).schemaVersion, 1);
  assert.equal((await fetch(origin + '/health')).status, 200);
});
