import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { inspectSummaryLines } from './report-summary-lines.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean' }, 'next-steps': { type: 'boolean' }, output: { type: 'string' },
  'summary-lines': { type: 'string' },
} });
assert.equal(process.platform, 'win32');
assert.match(values.target ?? '', /^[0-9a-f]{7,40}$/);
const linesPhase = values['summary-lines'];
if (linesPhase !== undefined) assert.ok(['before', 'after'].includes(linesPhase) && !values.baseline && !values['next-steps']);
const repo = resolve('.');
const root = await realpath(tmpdir());
const measurements = join(repo, '.qa-relay/measurements');
await mkdir(values.output ? dirname(resolve(values.output)) : measurements, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(measurements, 'inline-sources-'));
if (values.output) await mkdir(output);
const scratch = await mkdtemp(join(root, 'qa-relay-inline-sources-'));
const nextSteps = Boolean(values['next-steps']);
const heading = nextSteps ? '다음 단계' : '미해결 항목';
const result = { startedAt: new Date().toISOString(), windows: release(), viewport: [390, 844], heading, sourceRequests: [] };
let stack, browser;
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'report');
  await stack.prepare();
  stack.env.QA_AI_ENABLED = '1';
  for (const name of ['ai', 'backend', 'frontend']) await stack.start(name);
  const report = await stack.handoff();
  assert.equal(report.summaryMode, 'demo');
  const chosen = 'ev-checkout-blocked';
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  await page.viewport(...result.viewport);
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/evidence/') || request.method === 'POST') result.sourceRequests.push([request.method, path]);
  });
  await page.send('Network.enable');
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42&view=handoff' });
  result.items = await page.waitFor(label => {
    const section = [...document.querySelectorAll('#view section')].find(node => node.querySelector('h3')?.innerText === '데모 요약');
    const title = [...section?.querySelectorAll('h4') ?? []].find(node => node.innerText === label);
    const items = [...title?.nextElementSibling.querySelectorAll('li') ?? []];
    if (!items.length) return false;
    return items.map(item => ({ text: item.textContent, links: [...item.querySelectorAll('a')].map(a => a.getAttribute('href')) }));
  }, heading);
  const lines = nextSteps ? report.summary.nextSteps : report.summary.unresolved;
  assert.deepEqual(result.items.map(item => item.text), lines);
  const expectedLinks = lines.map(line => [...line.matchAll(/\[([^\]]+)\]/g)].map(([, id]) => {
    assert.ok(report.summary.evidenceIds.includes(id));
    return report.evidence.find(source => source.id === id).sourceUrl;
  }));
  assert.equal(result.items.length, 6);
  assert.deepEqual(result.items.map(item => item.links), values.baseline ? result.items.map(() => []) : expectedLinks);
  result.directLinks = result.items.reduce((n, item) => n + item.links.length, 0);
  if (linesPhase) result.summaryLines = await inspectSummaryLines(page, stack, report, linesPhase, output);
  if (nextSteps) {
    const board = await stack.board();
    assert.equal(board.pr.headSha, report.headSha);
    const rows = board.checks.filter(row => row.status !== 'passed');
    result.checks = rows.map(({ checkId, status, evidenceId }) => ({ checkId, status, evidenceId }));
    const actualKeys = lines.map(line => line.split(' · ')[0].replace(/^(?:필수|선택) 검사 /, ''));
    assert.deepEqual(actualKeys.toSorted(), rows.map(row => row.checkId).toSorted());
    for (const [i, key] of actualKeys.entries()) {
      const row = rows.find(check => check.checkId === key);
      assert.ok(row.evidenceId && report.summary.evidenceIds.includes(row.evidenceId));
      assert.deepEqual(expectedLinks[i], values.baseline ? [] : [row.sourceUrl]);
    }
    result.screen = await page.evaluate(() => ({
      pr: document.querySelector('#pr-number').textContent, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').innerText, reviewedAt: document.querySelector('#reviewed-at').dateTime,
    }));
    assert.deepEqual(result.screen, { pr: 'PR #42', sha: board.pr.headSha, review: '검토 보류', reviewedAt: board.reviewedAt });
    const title = '#view section:last-child h4:nth-of-type(2)';
    await page.evaluate(s => document.querySelector(s).scrollIntoView({ behavior: 'instant', block: 'start' }), title);
    result.headingTop = await page.waitFor(s => {
      const { top, bottom } = document.querySelector(s).getBoundingClientRect();
      return top >= 0 && bottom < innerHeight && { pixels: Math.round(top) };
    }, title);
    await page.capture(join(output, 'next-steps.png'));
  }
  result.requestsBeforeSelection = result.sourceRequests.length;
  assert.deepEqual(result.sourceRequests, []);

  // 기존 화면에서는 인용 목록으로 이동해야 같은 원본을 선택할 수 있다.
  const choice = values.baseline ? 'last-of-type' : (nextSteps ? 'nth-of-type(2)' : 'first-of-type');
  const list = '#view section:last-child h4:' + choice + ' + ul';
  const origin = linesPhase ? '#view section:last-child > h3 + *' : list;
  const selector = origin + ' a[data-evidence-id="' + chosen + '"]';
  result.tabsToSource = await page.tabTo(selector);
  await page.key('Enter');
  result.opened = await sourceDialog(page);
  assert.deepEqual([result.opened.id, result.opened.facts.SHA, result.opened.facts['실제 실행']], [chosen, report.headSha, '실행하지 않음']);
  assert.deepEqual(result.sourceRequests, [['GET', '/api/evidence/' + chosen]]);
  await page.key('Escape');
  result.focusReturned = await page.waitFor(s => document.activeElement.matches(s), selector);
  result.verified = true;
} finally {
  try { await browser?.close(); }
  finally {
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, verified: Boolean(result.verified), links: result.directLinks }));
    const path = await realpath(scratch);
    assert.equal(dirname(path).toLowerCase(), root.toLowerCase());
    assert.ok(basename(path).startsWith('qa-relay-inline-sources-'));
    await rm(path, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
