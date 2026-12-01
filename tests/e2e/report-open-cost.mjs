import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { command, exportProduct, LocalProduct, roundMs, within } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean', default: false },
  'trace-proxy': { type: 'boolean', default: false },
} });
assert.equal(process.platform, 'win32');
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/);
const repo = resolve('.');
const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'qa-relay-report-open-'));
const parent = join(repo, '.qa-relay/measurements');
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, 'report-open-'));
const result = { startedAt: new Date().toISOString(), windows: release(), reports: {} };
let stack, browser;

async function receivedBodies(page, events) {
  const readings = [];
  for (const { requestId, path, status } of events) {
    assert.equal(status, 200, path);
    const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId });
    const bytes = Buffer.from(body, base64Encoded ? 'base64' : 'utf8');
    const value = JSON.parse(bytes);
    readings.push({ path, bytes: bytes.length, historyRows: value.history?.length ?? 0 });
  }
  return readings;
}

function observeHistoryTransfer(page, url) {
  const started = performance.now();
  const snapshot = { bytesReceived: 0, chunks: 0 };
  const terminal = Promise.withResolvers();
  let id;
  const elapsed = () => roundMs(performance.now() - started);
  page.events.on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (request.method === 'GET' && request.url === url) {
      id = requestId;
      snapshot.requestMs = elapsed();
    }
  });
  page.events.on('Network.responseReceived', ({ requestId, response }) => {
    if (requestId === id) Object.assign(snapshot, { headersMs: elapsed(), status: response.status });
  });
  page.events.on('Network.dataReceived', ({ requestId, dataLength }) => {
    if (requestId !== id) return;
    snapshot.bytesReceived += dataLength;
    snapshot.chunks++;
    snapshot.lastChunkMs = elapsed();
  });
  for (const name of ['loadingFinished', 'loadingFailed']) {
    page.events.on('Network.' + name, event => {
      if (event.requestId !== id) return;
      Object.assign(snapshot, { terminal: name, terminalMs: elapsed(), error: event.errorText ?? null });
      terminal.resolve();
    });
  }
  return { snapshot, done: terminal.promise };
}

try {
  const { source, sha } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
  await stack.prepare();
  const configs = join(scratch, 'prs');
  command(python, ['tests/e2e/report_history_fixture.py', stack.evidence, configs], repo);
  Object.assign(stack.env, { QA_AI_ENABLED: '0', QA_ADDITIONAL_DEMOS_DIR: configs });
  await stack.start('backend');
  if (values['trace-proxy']) {
    stack.env.QA_TEST_PROXY_TRACE = join(scratch, 'proxy.jsonl');
    await writeFile(stack.env.QA_TEST_PROXY_TRACE, '');
    const observer = join(repo, 'tests/e2e/history-stream-observer.cjs').replaceAll('\\', '/');
    stack.env.NODE_OPTIONS = [stack.env.NODE_OPTIONS, '--require "' + observer + '"'].filter(Boolean).join(' ');
  }
  await stack.start('frontend');
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  const events = [];
  page.events.on('Network.responseReceived', ({ requestId, response, type }) => {
    const url = new URL(response.url);
    if (type === 'Fetch' && url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) {
      events.push({ requestId, path: url.pathname + url.search, status: response.status });
    }
  });
  await page.send('Network.enable');

  for (const number of [49, 48]) {
    events.length = 0;
    const start = performance.now();
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + number + '&view=handoff' });
    const view = await page.waitFor(pr => {
      const rows = [...document.querySelectorAll('#view tbody tr')];
      if (document.querySelector('#pr-number')?.textContent !== 'PR #' + pr || rows.length !== 4
          || !document.querySelector('#view')?.innerText.includes('요약 미제공')) return false;
      return { review: document.querySelector('#review-state').innerText,
        checks: rows.map(row => row.querySelector('.badge').innerText), sha: document.querySelector('#head-sha').textContent };
    }, number);
    const readyMs = roundMs(performance.now() - start);
    assert.deepEqual(view, { review: '검토 가능', checks: ['통과', '통과', '실패', '건너뜀'], sha: '7'.repeat(40) });
    const requests = await receivedBodies(page, events);
    const historyRows = requests.reduce((sum, r) => sum + r.historyRows, 0);
    result.reports[number] = { view, requests, historyRows, bytes: requests.reduce((sum, r) => sum + r.bytes, 0), readyMs };
    assert.equal(historyRows, values.baseline ? (number === 48 ? 2052 : 4) : 0);
    assert.ok(requests.some(r => r.path === '/api/prs/' + number + '/handoff?include=checks'));
  }

  events.length = 0;
  const transfer = observeHistoryTransfer(page, stack.origin.frontend + '/api/prs/48');
  result.historyTransfer = transfer.snapshot;
  await page.click('#history-nav');
  const firstSource = 'ev-48-1-0-2';
  try {
    await page.waitFor(id => document.querySelector('#view details a[data-evidence-id="' + id + '"]')?.getClientRects().length, firstSource);
  } catch (error) {
    // 원래 7초 인수 실패를 보존하고, 프록시가 오류를 반환했는지 또는 본문이 늦었는지만 추가로 관찰한다.
    result.historyAtDeadline = { ...transfer.snapshot };
    try { await within(transfer.done, 10000, '이력 네트워크 완료 미관찰'); }
    catch (networkError) { result.historyObservation = networkError.message; }
    throw error;
  }
  const history = await receivedBodies(page, events);
  assert.equal(history.reduce((sum, r) => sum + r.historyRows, 0), 2052);
  await page.click('#view details a[data-evidence-id="' + firstSource + '"]');
  const original = await sourceDialog(page);
  assert.deepEqual([original.id, original.facts.PR, original.facts.SHA, original.facts['관찰 결과']],
    [firstSource, '#48', '1'.padStart(40, '0'), '통과']);
  result.history = { requests: history, sourceId: original.id, sourceSha: original.facts.SHA };
  result.verified = true;
} catch (error) {
  result.error = error.message;
  if (browser?.page) {
    result.lastView = await browser.page.evaluate(() => ({
      url: location.pathname + location.search, status: document.querySelector('#page-status')?.innerText,
      title: document.querySelector('#view-title')?.innerText, groups: document.querySelectorAll('#view details').length,
      firstSources: [...document.querySelectorAll('#view a[data-evidence-id]')].slice(0, 8).map(link => link.dataset.evidenceId),
    }));
  }
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    await stack?.close();
    if (stack?.env.QA_TEST_PROXY_TRACE) {
      result.proxy = (await readFile(stack.env.QA_TEST_PROXY_TRACE, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    }
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, verified: Boolean(result.verified) }));
    const path = await realpath(scratch);
    assert.equal(dirname(path).toLowerCase(), temp.toLowerCase());
    assert.ok(basename(path).startsWith('qa-relay-report-open-'));
    await rm(path, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
