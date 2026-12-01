import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { readCompletedDownload } from './saved-handoff.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, 'backend-target': { type: 'string' }, baseline: { type: 'boolean' },
} });
assert.equal(process.platform, 'win32');
for (const option of ['target', 'backend-target']) if (values[option]) assert.match(values[option], /^[0-9a-f]{7,40}$/);
const repo = resolve('.');
const oldId = 'ev-previous-checkout';
const cited = '[' + oldId + ']';

async function readWindow(page, origin) {
  await page.send('Page.navigate', { url: origin + '/?pr=42&view=handoff' });
  await page.waitFor(() => document.querySelector('#view section dl') && document.querySelector('#view tbody'));
  return page.evaluate(marker => {
    const [basis, summary] = document.querySelectorAll('#view section');
    return { mode: summary.querySelector('h3').innerText, displaysPriorCitation: summary.innerText.includes(marker),
      review: document.querySelector('#review-state').innerText, sha: document.querySelector('#head-sha').textContent,
      checks: basis.querySelectorAll('tbody tr').length,
      sources: [...basis.querySelectorAll('a[data-evidence-id]')].map(a => a.dataset.evidenceId).sort() };
  }, cited);
}

async function serveSummary(port, value, requests) {
  const replacement = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    requests.push({ path: request.url, sha: input.headSha,
      allowedIds: input.checks.map(check => check.evidenceId).filter(Boolean).sort() });
    const body = Buffer.from(JSON.stringify(value));
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length }).end(body);
  });
  replacement.listen(port, '127.0.0.1');
  await once(replacement, 'listening');
  return replacement;
}

async function closeSummary(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'qa-relay-citations-'));
const measurements = join(repo, '.qa-relay/measurements');
await mkdir(measurements, { recursive: true });
const output = await mkdtemp(join(measurements, 'report-citations-'));
const result = { startedAt: new Date().toISOString(), windows: release(), priorEvidence: oldId,
  provider: '로컬 결정론적 AI와 이전 회차의 인용이 섞인 합성 대역', preparedRequests: [] };
let stack, browser, replacement;
try {
  const { source, sha } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ source, scratch, python, http: [] }, 'report');
  if (values['backend-target']) {
    const previous = join(scratch, 'previous');
    await mkdir(previous);
    const archived = await exportProduct(repo, previous, values['backend-target']);
    stack.backendSource = archived.source;
    result.backendSha = archived.sha;
  }
  await stack.prepare();
  stack.env.QA_AI_ENABLED = '1';
  delete stack.env.QA_ADDITIONAL_DEMOS_DIR;
  for (const name of ['ai', 'backend', 'frontend']) await stack.start(name);
  const valid = await stack.handoff();
  const prior = await stack.request('/api/evidence/' + oldId, 'Evidence');
  assert.notEqual(prior.headSha, valid.headSha);
  assert.equal(valid.summaryMode, 'demo');
  result.priorSha = prior.headSha;
  const ids = valid.evidence.map(item => item.id).sort();
  assert.ok(!ids.includes(oldId));
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  result.healthy = await readWindow(browser.page, stack.origin.frontend);
  assert.equal(result.healthy.mode, '데모 요약');
  assert.deepEqual(result.healthy.sources, ids);
  const mixed = structuredClone(valid.summary);
  mixed.summary += '\n결제 흐름 관찰 ' + cited;
  mixed.unresolved.push('결제 흐름 원본 확인 ' + cited);
  mixed.nextSteps.push('결제 흐름의 관찰 시각 대조 ' + cited);
  result.fixture = { summaryLine: mixed.summary.split('\n').at(-1), unresolvedLine: mixed.unresolved.at(-1),
    nextStep: mixed.nextSteps.at(-1), declaredIds: mixed.evidenceIds };
  await stack.stop('ai');
  replacement = await serveSummary(stack.ports.ai, mixed, result.preparedRequests);
  const report = await stack.handoff();
  const sections = [report.summary?.summary, ...(report.summary?.unresolved ?? []), ...(report.summary?.nextSteps ?? [])];
  result.plainReport = { mode: report.summaryMode, linesWithPriorCitation: sections.filter(line => line?.includes(cited)).length,
    review: report.reviewState, sha: report.headSha, sources: report.evidence.map(item => item.id).sort() };
  result.detailedWindow = await readWindow(browser.page, stack.origin.frontend);
  assert.equal(result.preparedRequests.length, 2);
  for (const request of result.preparedRequests) assert.deepEqual(request.allowedIds, ids);
  assert.deepEqual(result.plainReport.sources, ids);
  assert.equal(result.plainReport.review, valid.reviewState);
  assert.equal(result.plainReport.sha, valid.headSha);
  assert.deepEqual(result.detailedWindow, { ...result.healthy, mode: values.baseline ? '데모 요약' : '요약 미제공',
    displaysPriorCitation: Boolean(values.baseline) });
  const oldBackend = values.baseline || values['backend-target'];
  assert.equal(result.plainReport.mode, oldBackend ? 'demo' : 'unavailable');
  assert.equal(result.plainReport.linesWithPriorCitation, oldBackend ? 3 : 0);
  if (!values.baseline) {
    const folder = join(stack.dir, 'download');
    await mkdir(folder);
    await browser.page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
    await browser.page.click('#save-report');
    const { path, bytes } = await readCompletedDownload(folder);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert.ok(text.includes('요약 미제공') && text.includes('검토 보류') && text.includes(valid.headSha));
    assert.ok(!text.includes(oldId));
    for (const id of ids) assert.ok(text.includes('/api/evidence/' + id));
    assert.equal(result.preparedRequests.length, 2);
    result.savedFile = { name: basename(path), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      priorCitationPresent: false, currentSources: ids.length, mode: '요약 미제공' };
    await writeFile(join(output, basename(path)), bytes);
    await closeSummary(replacement);
    replacement = undefined;
    await stack.start('ai');
    result.restored = await readWindow(browser.page, stack.origin.frontend);
    assert.deepEqual(result.restored, result.healthy);
  }
  result.verified = true;
} finally {
  try { await browser?.close(); }
  finally {
    if (replacement) await closeSummary(replacement);
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(output, result.plainReport?.mode, result.plainReport?.linesWithPriorCitation);
    const path = await realpath(scratch);
    assert.equal(dirname(path).toLowerCase(), temp.toLowerCase());
    assert.match(basename(path), /^qa-relay-citations-[a-z0-9]+$/i);
    await rm(path, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
