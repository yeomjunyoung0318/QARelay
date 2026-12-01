import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  target: { type: 'string' }, output: { type: 'string' }, legacy: { type: 'boolean', default: false },
  'report-first': { type: 'boolean', default: false },
} });
assert.equal(process.platform, 'win32');
if (values.target) assert.match(values.target, /^[0-9a-f]{7,40}$/);

async function nextEvent(stack, attempt, status) {
  const template = JSON.parse(await readFile(join(stack.evidence, 'ev-checkout-blocked.json'), 'utf8'));
  const id = 'ev-handoff-attempt-' + attempt;
  const observedAt = `2026-01-12T11:${String(40 + attempt).padStart(2, '0')}:00Z`;
  const record = { ...template, id, attempt, status, observedAt, executed: ['passed', 'failed'].includes(status) };
  await writeFile(join(stack.evidence, id + '.json'), JSON.stringify(record));
  const { kind, message, executed, id: evidenceId, ...observation } = record;
  return { ...observation, evidenceId, eventId: 'event-handoff-attempt-' + attempt };
}

async function schedulingProxy(stack, pending) {
  // 두 독립 조회 사이에 실제 수집을 한 번 완료해야 동일 상태의 낡은 헤더도 재현된다.
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'GET');
      const detailed = '/api/prs/42/handoff?include=checks';
      assert.ok(['/api/prs', '/api/prs/42', '/api/prs/42/handoff', detailed].includes(request.url));
      if (request.url === '/api/prs/42') pending.boardReads++;
      if (request.url === '/api/prs/42/handoff' || request.url === detailed) {
        pending.reportReads++;
        if (pending.event) {
          const event = pending.event;
          pending.event = undefined;
          await stack.request('/api/events', 'EventReceipt', { method: 'POST', body: event, status: 201, service: 'backend' });
        }
      }
      const resource = values.legacy && request.url === detailed ? '/api/prs/42/handoff' : request.url;
      const upstream = await fetch(stack.origin.backend + resource, { redirect: 'error', signal: AbortSignal.timeout(7000) });
      const headers = { 'Content-Type': 'application/json; charset=utf-8' };
      const time = upstream.headers.get('QA-Reviewed-At');
      if (!values.legacy && time !== null) headers['QA-Reviewed-At'] = time;
      response.writeHead(upstream.status, headers);
      response.end(await upstream.text());
    } catch (error) {
      response.writeHead(500);
      response.end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function main() {
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(join(temp, 'qa-relay-handoff-'));
  const parent = join(repo, '.qa-relay', 'measurements');
  await mkdir(parent, { recursive: true });
  const output = values.output ? resolve(values.output) : await mkdtemp(join(parent, 'handoff-change-'));
  if (values.output) await mkdir(output);
  const result = {
    startedAt: new Date().toISOString(), legacy: values.legacy, passed: false,
    cases: ['skipped', 'passed', 'failed'].map((checkStatus, index) => ({
      attempt: index + 2, checkStatus, outcome: 'not_run',
    })),
  };
  let stack, browser, proxy;
  try {
    const { sha, source } = await exportProduct(repo, scratch, values.target ?? 'HEAD');
    result.codeSha = sha;
    const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
    stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
    await stack.prepare();
    stack.env.QA_AI_ENABLED = '1';
    await stack.start('ai');
    await stack.start('backend');
    const pending = {};
    proxy = await schedulingProxy(stack, pending);
    stack.env.QA_BACKEND_URL = 'http://127.0.0.1:' + proxy.address().port;
    await stack.start('frontend');
    browser = new WindowsBrowser(stack);
    await browser.open();

    for (const row of result.cases) {
      row.outcome = 'failed';
      const { attempt, checkStatus: status } = row;
      if (status === 'failed') await stack.stop('ai');
      const summaryLabel = status === 'failed' ? '요약 미제공' : '데모 요약';
      const event = await nextEvent(stack, attempt, status);
      Object.assign(pending, { event, boardReads: 0, reportReads: 0 });
      const url = stack.origin.frontend + '/?pr=42&view=handoff&attempt=' + attempt;
      await browser.page.send('Page.navigate', { url });
      const display = await browser.page.waitFor((evidenceId, mode) => {
        const view = document.querySelector('#view');
        if (!view?.querySelector('a[data-evidence-id="' + evidenceId + '"]') || !view.innerText.includes(mode)) return false;
        return { reviewedAt: document.querySelector('#reviewed-at').dateTime, review: document.querySelector('#review-state').innerText.trim() };
      }, event.evidenceId, summaryLabel);
      Object.assign(row, { evidenceId: event.evidenceId, expectedTime: event.observedAt,
        displayedTime: display.reviewedAt, displayedReview: display.review, summaryLabel,
        boardReads: pending.boardReads, reportReads: pending.reportReads });
      assert.equal(display.reviewedAt, event.observedAt);
      assert.equal(display.review, status === 'passed' ? '검토 가능' : '검토 보류');
      const initialBoardReads = values['report-first'] ? 0 : 1;
      assert.deepEqual([pending.boardReads, pending.reportReads], [initialBoardReads + Number(values.legacy), 1]);
      row.outcome = 'passed';
    }
    result.passed = true;
  } catch (error) {
    result.error = error.message;
    throw error;
  } finally {
    try {
      await browser?.close();
    } finally {
      if (proxy) { proxy.closeAllConnections(); await new Promise(done => proxy.close(done)); }
      await stack?.close();
      result.finishedAt = new Date().toISOString();
      result.counts = { passed: 0, failed: 0, skipped: 0, not_run: 0 };
      for (const row of result.cases) result.counts[row.outcome]++;
      await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
      console.log(JSON.stringify({ output, success: result.passed, counts: result.counts }));
      const dir = await realpath(scratch);
      assert.equal(dirname(dir).toLowerCase(), temp.toLowerCase());
      assert.ok(basename(dir).startsWith('qa-relay-handoff-'));
      await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

await main();
