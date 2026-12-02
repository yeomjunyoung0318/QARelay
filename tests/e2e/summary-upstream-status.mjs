import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { command, exportProduct, loadJson, LocalProduct } from './local-product.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, phase: { type: 'string' }, output: { type: 'string' },
  timeline: { type: 'boolean' },
} });
assert.equal(process.platform, 'win32');
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/);
assert.ok(['before', 'after'].includes(values.phase));
const root = resolve('.');
const temp = await realpath(tmpdir());
const work = await mkdtemp(join(temp, 'qa-relay-upstream-'));
const evidence = { startedAt: new Date().toISOString(), windows: release(), phase: values.phase, observations: [] };
let product, adapter;

async function tracedSpans(directory, id) {
  for (let attempt = 0; attempt < 40; attempt++) {
    for (const file of await readdir(directory)) {
      if (!file.endsWith('.jsonl')) continue;
      const lines = (await readFile(join(directory, file), 'utf8')).split('\n').slice(0, -1);
      for (const line of lines) {
        const spans = JSON.parse(line).resourceSpans[0].scopeSpans[0].spans;
        if (spans[0]?.traceId === id) return spans;
      }
    }
    await pause(50);
  }
  throw new Error('보고서 요청과 같은 traceId의 완료된 OTLP 레코드가 없습니다.');
}

function spanAttributes(span) {
  return Object.fromEntries(span.attributes.map(({ key, value }) => [key, Object.values(value)[0]]));
}

async function observe(name, expectedStatus, mode, reference) {
  const traceId = randomBytes(16).toString('hex');
  const response = await fetch(product.origin.frontend + '/api/prs/42/handoff?include=checks', {
    headers: { traceparent: '00-' + traceId + '-a14a5b29aac859cd-01' }, signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, 200);
  const { report, checks } = await response.json();
  assert.equal(report.summaryMode, mode);
  assert.equal(report.prNumber, reference.pr.number);
  assert.equal(report.headSha, reference.pr.headSha);
  assert.equal(report.reviewState, reference.reviewState);
  assert.equal(response.headers.get('QA-Reviewed-At'), reference.reviewedAt);
  assert.deepEqual(checks, reference.checks);
  const originals = reference.checks.filter(row => row.evidenceId).map(row => row.evidenceId);
  assert.deepEqual(report.evidence.map(item => item.id), originals);

  const spans = await tracedSpans(product.env.QA_OTLP_DIR, traceId);
  const server = spans.find(span => span.name === 'qa.http.request');
  const handoff = spans.find(span => span.name === 'qa.handoff.build');
  const clients = spans.filter(span => span.name === 'qa.summary.request');
  assert.equal(clients.length, 1);
  const [client] = clients;
  assert.equal(client.kind, 3);
  assert.equal(client.parentSpanId, handoff.spanId);
  assert.equal(handoff.parentSpanId, server.spanId);
  assert.equal(spanAttributes(server)['http.response.status_code'], '200');
  assert.equal(client.status.code, mode === 'demo' ? 1 : 2);
  const attrs = spanAttributes(client);
  assert.equal(attrs['qa.summary.mode'], mode);
  const httpAttribute = client.attributes.find(item => item.key === 'http.response.status_code');
  const status = httpAttribute?.value.intValue ?? null;
  const expected = values.phase === 'after' && expectedStatus !== null ? String(expectedStatus) : null;
  assert.equal(status, expected);
  if (httpAttribute) assert.deepEqual(httpAttribute.value, { intValue: expected });
  let timeline;
  if (values.timeline) {
    const reportPath = join(product.run.source, 'ops/observability/trace_report.py');
    const reportText = command(product.run.python, [reportPath, product.env.QA_OTLP_DIR, '--trace-id', traceId]);
    timeline = JSON.parse(reportText).timeline;
    const received = timeline.find(item => item.spanId === server.spanId);
    const upstream = timeline.find(item => item.spanId === client.spanId);
    assert.equal(received.httpStatus ?? null, values.phase === 'after' ? 200 : null);
    assert.equal(upstream.httpStatus ?? null, expected === null ? null : expectedStatus);
    assert.equal(upstream.error, mode !== 'demo');
  }
  evidence.observations.push({ name, traceId, adapterStatus: expectedStatus, reportStatus: response.status,
    reviewState: report.reviewState, reviewedAt: reference.reviewedAt, originals, summaryMode: mode,
    clientStatus: client.status.code, clientAttributes: attrs, reportedUpstreamStatus: status, timeline });
}

async function closeAdapter() {
  if (!adapter) return;
  adapter.closeAllConnections();
  await new Promise(resolve => adapter.close(resolve));
  adapter = undefined;
}

try {
  const { source, sha } = await exportProduct(root, work, values.target, ['ops/observability/trace_report.py']);
  evidence.product = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  product = new LocalProduct({ source, scratch: work, python, http: [] }, 'summary-status');
  await product.prepare();
  delete product.env.QA_ADDITIONAL_DEMOS_DIR;
  product.env.QA_AI_ENABLED = '1';
  product.env.QA_OTLP_DIR = join(product.dir, 'traces');
  await mkdir(product.env.QA_OTLP_DIR);
  await product.start('backend');
  await product.start('frontend');
  const board = await product.board();
  assert.equal(board.checks.length, 7);
  const invalid = await loadJson(join(source, 'contracts/examples/summary-output.json'));
  invalid.evidenceIds = ['ev-previous-sha'];
  const received = [];
  let adapterStatus = 503;
  adapter = createServer(async (req, res) => {
    req.resume();
    await once(req, 'end');
    received.push([req.method, req.url, adapterStatus]);
    res.writeHead(adapterStatus, { 'Content-Type': 'application/json' }).end(JSON.stringify(invalid));
  });
  adapter.listen(product.ports.ai, '127.0.0.1');
  await once(adapter, 'listening');
  await observe('adapter-503', 503, 'unavailable', board);
  adapterStatus = 200;
  await observe('invalid-citation-200', 200, 'unavailable', board);
  assert.deepEqual(received, [['POST', '/v1/summaries', 503], ['POST', '/v1/summaries', 200]]);
  evidence.controlledRequests = received;
  await closeAdapter();
  await observe('adapter-stopped', null, 'unavailable', board);
  await product.start('ai');
  await observe('demo-recovered', 200, 'demo', board);
  evidence.verified = true;
} finally {
  try {
    await closeAdapter();
    await product?.close();
  } finally {
    const dir = await realpath(work);
    assert.equal(dirname(dir).toLowerCase(), temp.toLowerCase());
    assert.ok(basename(dir).startsWith('qa-relay-upstream-'));
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
  evidence.finishedAt = new Date().toISOString();
  const output = values.output ?? join(root, '.qa-relay', 'summary-status-' + Date.now() + '.json');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, verified: Boolean(evidence.verified), observations: evidence.observations.length }));
}
