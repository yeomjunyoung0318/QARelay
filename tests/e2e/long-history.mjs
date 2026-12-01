import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const repo = resolve('.');
const checks = 12, attempts = 24;
const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean', default: false },
} });
assert.equal(process.platform, 'win32');
if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);
const parent = await realpath(tmpdir());
const scratch = await mkdtemp(join(parent, 'qa-relay-history-size-'));
const measurements = join(repo, '.qa-relay/measurements');
await mkdir(measurements, { recursive: true });
const output = await mkdtemp(join(measurements, 'history-size-'));
const result = { windows: release(), startedAt: new Date().toISOString(), checks, attempts, width: 390 };
let stack, browser;
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
  await stack.prepare();
  const demos = join(scratch, 'demos');
  await mkdir(demos);
  const pr = { number: 45, title: '합성 회귀 이력', headSha: '4'.repeat(40), requiredChecks: ['case-01', 'case-02'] };
  const initialEvents = [];
  for (let n = 1; n <= checks; n++) {
    const checkId = 'case-' + String(n).padStart(2, '0');
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const tag = checkId + '-' + String(attempt).padStart(2, '0');
      const evidenceId = 'ev-' + tag;
      const status = attempt === 1 ? 'failed' : n === 2 && attempt === attempts ? 'environment_blocked' : 'passed';
      const observation = { schemaVersion: 1, prNumber: pr.number, headSha: attempt <= 6 ? '3'.repeat(40) : pr.headSha,
        checkId, attempt, sequence: 1, status, observedAt: new Date(Date.UTC(2026, 0, 12, 11, attempt, n)).toISOString() };
      initialEvents.push({ ...observation, eventId: 'event-' + tag, evidenceId });
      await writeFile(join(stack.evidence, evidenceId + '.json'), JSON.stringify({ ...observation, id: evidenceId,
        kind: 'check_result', executed: status !== 'environment_blocked', message: '합성 보드 이력' }));
    }
  }
  await writeFile(join(demos, '45.json'), JSON.stringify({ schemaVersion: 1, pr, initialEvents, rerunEvents: [] }));
  Object.assign(stack.env, { QA_ADDITIONAL_DEMOS_DIR: demos, QA_AI_ENABLED: '0' });
  await stack.start('backend');
  await stack.start('frontend');
  const api = await stack.request('/api/prs/45', 'Board');
  assert.equal(api.history.length, checks * attempts);
  assert.equal(api.reviewState, 'on_hold');
  result.historyCount = api.history.length;
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  await page.viewport(390, 844);
  const network = [];
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) network.push(url.pathname);
  });
  await page.send('Network.enable');
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=45&view=history' });
  await page.waitFor(count => document.querySelectorAll('#view details').length === count, checks);
  result.initial = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const groups = [...document.querySelectorAll('#view details')];
    return { rendered: groups.reduce((sum, group) => sum + group.querySelectorAll('ol li').length, 0),
      perGroup: groups.map(group => group.querySelectorAll('ol li').length),
      openGroups: groups.filter(group => group.open).length, pageHeight: document.documentElement.scrollHeight,
      width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth };
  });
  if (values.baseline) {
    assert.equal(result.initial.rendered, checks * attempts);
  } else {
    assert.deepEqual(result.initial.perGroup, Array(checks).fill(5));
    assert.equal(result.initial.width, result.initial.scrollWidth);
    const startRequests = network.length;
    const toggle = '#view details:first-of-type button';
    await page.tabTo(toggle);
    await page.key('Space');
    await page.waitFor(() => document.querySelector('#view details a[data-evidence-id="ev-case-01-01"]')?.getClientRects().length);
    const visible = await page.evaluate(() => [...document.querySelectorAll('#view details')].map(d => d.querySelectorAll('ol li').length));
    assert.deepEqual(visible, [attempts, ...Array(checks - 1).fill(5)]);
    result.expandedRowsByGroup = visible;
    assert.equal(await page.evaluate(s => document.activeElement.matches(s)
      && document.activeElement.getAttribute('aria-expanded') === 'true', toggle), true);
    await page.key('Space');
    await page.waitFor(() => document.querySelector('#view details').querySelectorAll('ol li').length === 5);
    result.rowsAfterCollapse = await page.evaluate(() => document.querySelectorAll('#view details ol li').length);
    assert.equal(result.rowsAfterCollapse, checks * 5);
    assert.equal(await page.evaluate(s => document.activeElement.matches(s)
      && document.activeElement.getAttribute('aria-expanded') === 'false', toggle), true);
    result.keyboardFocusPreserved = true;
    await page.key('Space');
    await page.waitFor(() => document.querySelector('#view details a[data-evidence-id="ev-case-01-01"]')?.getClientRects().length);
    result.requestsToToggle = network.length - startRequests;
    assert.equal(result.requestsToToggle, 0);
    await page.click('a[data-evidence-id="ev-case-01-01"]');
    const detail = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message')
      && Object.fromEntries([...document.querySelectorAll('dialog dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
    assert.deepEqual([detail['관찰 결과'], detail['검사'], detail.PR, detail.SHA], ['실패', 'case-01', '#45', '3'.repeat(40)]);
    result.oldestSource = 'ev-case-01-01';
    result.oldestSourceRequests = network.filter(path => path === '/api/evidence/' + result.oldestSource).length;
    assert.equal(result.oldestSourceRequests, 1);
    await page.key('Escape');
  }
  result.verified = true;
} finally {
  try { await browser?.close(); }
  finally {
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, rows: result.initial?.rendered, height: result.initial?.pageHeight, verified: Boolean(result.verified) }));
    const dir = await realpath(scratch);
    assert.equal(dirname(dir).toLowerCase(), parent.toLowerCase());
    assert.ok(basename(dir).startsWith('qa-relay-history-size-'));
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
