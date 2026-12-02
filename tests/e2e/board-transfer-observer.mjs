import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { roundMs, within } from './local-product.mjs';

export const boardPath = '/api/prs/48';
export const rerunPath = '/api/demo/prs/48/rerun';
export const targetSha = '7'.repeat(40);
export const oldSource = 'ev-48-1-0-2';

// 완료 신호와 CDP 원문을 같은 요청 ID로 연결한다. 요청을 가로채거나 다시 보내지 않는다.
export async function observeBrowserRequests(page, origin, verifyBytes, rawDirectory) {
  const started = performance.now();
  const elapsed = () => roundMs(performance.now() - started);
  const items = [];
  const byId = new Map();
  page.events.on('Network.requestWillBeSent', ({ requestId, request, type }) => {
    const url = new URL(request.url);
    if (type !== 'Fetch' || url.origin !== origin || !url.pathname.startsWith('/api/')) return;
    const info = { method: request.method, path: url.pathname + url.search, requestMs: elapsed(), bytesReceived: 0, chunks: 0 };
    if (rawDirectory) Object.assign(info, { requestId, url: url.href });
    if (request.postData !== undefined) info.requestBody = request.postData;
    const item = { id: requestId, info, done: Promise.withResolvers() };
    items.push(item);
    byId.set(requestId, item);
  });
  page.events.on('Network.responseReceived', ({ requestId, response }) => {
    const item = byId.get(requestId);
    if (item) Object.assign(item.info, { status: response.status, headersMs: elapsed() });
  });
  page.events.on('Network.dataReceived', ({ requestId, dataLength }) => {
    const item = byId.get(requestId);
    if (!item) return;
    item.info.bytesReceived += dataLength;
    item.info.chunks++;
    item.info.lastChunkMs = elapsed();
  });
  for (const terminal of ['loadingFinished', 'loadingFailed']) {
    page.events.on('Network.' + terminal, data => {
      const item = byId.get(data.requestId);
      if (!item) return;
      Object.assign(item.info, { terminal, terminalMs: elapsed(), error: data.errorText ?? null });
      item.done.resolve();
    });
  }
  await page.send('Network.enable');

  async function body(item) {
    await within(item.done.promise, 7000, 'Chrome 본문 완료 미관찰 ' + item.info.path);
    assert.equal(item.info.terminal, 'loadingFinished', item.info.error ?? item.info.path);
    assert.equal(item.info.status, 200, item.info.path);
    const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId: item.id });
    const bytes = Buffer.from(body, base64Encoded ? 'base64' : 'utf8');
    if (verifyBytes) assert.equal(bytes.length, item.info.bytesReceived, item.info.path);
    const value = JSON.parse(bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    item.info.sha256 = sha256;
    const summary = { path: item.info.path, bytes: bytes.length, historyRows: value.history?.length ?? 0 };
    if (rawDirectory) {
      const rawBody = 'body-' + sha256 + '.json.gz';
      try { await writeFile(join(rawDirectory, rawBody), gzipSync(bytes), { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      item.info.rawBody = rawBody;
      Object.assign(summary, { requestId: item.id, url: item.info.url, method: item.info.method, status: item.info.status, sha256, rawBody });
    }
    return { bytes, value, summary };
  }
  return { items, body, elapsed };
}

export function checkBoard({ value, bytes }, fixture) {
  assert.equal(bytes.length, fixture.bodyBytes);
  assert.deepEqual([value.schemaVersion, value.pr.number, value.pr.headSha, value.reviewState, value.reviewedAt],
    [1, 48, targetSha, 'reviewable', '2026-01-12T11:00:00Z']);
  assert.deepEqual(value.pr.requiredChecks, ['unit-tests', 'checkout-flow']);
  assert.deepEqual(value.checks.map(check => [check.checkId, check.status]),
    [['unit-tests', 'passed'], ['checkout-flow', 'passed'], ['report-format', 'failed'], ['keyboard', 'skipped']]);
  assert.equal(value.history.length, fixture.rows);
  assert.ok(value.history.every(event => event.prNumber === 48));
  assert.equal(new Set(value.history.map(event => event.eventId)).size, fixture.rows);
  const previous = value.history.filter(event => event.headSha !== targetSha);
  const previousShas = new Set(previous.map(event => event.headSha)).size;
  assert.deepEqual([previous.length, previousShas], [2048, 128]);
  assert.ok(previous.some(event => event.evidenceId === fixture.oldEvidenceId));
  return { sha: value.pr.headSha, historyRows: value.history.length, previousRows: previous.length,
    previousShas, currentRows: value.history.length - previous.length, reviewState: value.reviewState };
}

export function compareProxyAndChrome(events, browser, fixture) {
  const comparisons = [];
  for (const [method, path] of [['GET', boardPath], ['POST', rerunPath]]) {
    const records = events.filter(event => event.method === method && event.path === path);
    const upstream = records.filter(row => row.direction === 'backend-to-proxy');
    const downstream = records.filter(row => row.direction === 'proxy-to-browser');
    assert.deepEqual(upstream.map(row => row.event), ['headers', 'end', 'close'], method);
    assert.deepEqual(downstream.filter(row => row.event !== 'three-seconds').map(row => row.event), ['finish', 'close'], method);
    const client = browser.filter(row => row.method === method && row.path === path);
    assert.equal(client.length, 1, method + ' 요청 수');
    const [chrome] = client;
    assert.deepEqual([upstream[0].status, Number(upstream[0].length), chrome.status, chrome.terminal],
      [200, fixture.bodyBytes, 200, 'loadingFinished']);
    assert.equal(chrome.bytesReceived, fixture.bodyBytes);
    assert.equal(chrome.sha256, fixture.bodySha256);
    const writes = downstream.filter(row => row.event === 'finish' || row.event === 'close');
    for (const row of [...upstream.slice(1), ...writes]) {
      assert.equal(row.bytes, chrome.bytesReceived, row.event);
      assert.equal(row.sha256, chrome.sha256, row.direction);
    }
    assert.ok(upstream.slice(1).every(row => row.complete) && writes.every(row => row.finished && row.status === 200));
    comparisons.push({ method, path, declared: Number(upstream[0].length), upstreamEnd: upstream[1],
      downstreamFinish: writes[0], browserTerminal: chrome.terminal, browserBytes: chrome.bytesReceived,
      browserSha256: chrome.sha256, matchesRecordedDirectSha256: true });
  }
  return comparisons;
}
