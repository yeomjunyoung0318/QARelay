import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';
import { inspectLongSubmittedHistory, inspectSubmittedHistory } from './submitted-history.mjs';

const repo = resolve('.');
const { values } = parseArgs({ options: {
  target: { type: 'string' }, 'backend-target': { type: 'string' }, baseline: { type: 'boolean', default: false },
  'report-first': { type: 'boolean', default: false }, 'submitted-history': { type: 'string' },
  'long-attempt': { type: 'string' }, output: { type: 'string' },
} });
assert.equal(process.platform, 'win32');
for (const ref of [values.target, values['backend-target']]) if (ref) assert.match(ref, /^[a-f0-9]{7,40}$/);
assert.ok(!(values.baseline && values['backend-target']), '수정 전 전체 제품과 구버전 백엔드 조합은 따로 실행합니다.');
if (values['submitted-history']) assert.ok(['before', 'after'].includes(values['submitted-history']) && values['report-first']);
if (values['long-attempt']) assert.ok(['before', 'after'].includes(values['long-attempt']) && values['report-first']
  && !values['submitted-history'] && !values['backend-target'] && !values.baseline);
const definitions = [
  { checkId: 'unit-tests', required: true, status: 'passed', evidenceId: 'ev-724f1' },
  { checkId: 'checkout-flow', required: true, status: 'failed', evidenceId: 'ev-1bd52' },
  { checkId: 'report-format', required: false, status: 'failed', evidenceId: 'ev-c8513' },
];

async function prepareDemo(stack) {
  const demos = join(stack.dir, 'prs');
  await mkdir(demos);
  const headSha = '6'.repeat(40);
  const pr = { number: 46, title: '인수인계 시점의 검사 결과', headSha,
    requiredChecks: definitions.filter(item => item.required).map(item => item.checkId) };
  const initialEvents = [];
  for (const [index, item] of definitions.entries()) {
    const observation = { schemaVersion: 1, prNumber: pr.number, headSha, checkId: item.checkId,
      status: item.status, attempt: 1, sequence: 1, observedAt: new Date(Date.UTC(2026, 0, 12, 9, index)).toISOString() };
    initialEvents.push({ ...observation, evidenceId: item.evidenceId, eventId: 'event-46-' + index });
    const record = { ...observation, id: item.evidenceId, kind: 'check_result', executed: true,
      message: '합성 데이터로 실행한 검사 결과입니다.' };
    await writeFile(join(stack.evidence, item.evidenceId + '.json'), JSON.stringify(record));
  }
  await writeFile(join(demos, '46.json'), JSON.stringify({ schemaVersion: 1, pr, initialEvents, rerunEvents: [] }));
  Object.assign(stack.env, { QA_ADDITIONAL_DEMOS_DIR: demos, QA_AI_ENABLED: '0' });
}

async function openOriginal(page, id) {
  await page.click('a[data-evidence-id="' + id + '"]');
  const detail = await page.waitFor(wanted => {
    const dialog = document.querySelector('dialog[open]');
    if (dialog?.querySelector('#evidence-body > p')?.textContent !== wanted || !dialog.querySelector('.evidence-message')) return false;
    return Object.fromEntries([...dialog.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
  }, id);
  return { id, checkId: detail['검사'], status: detail['관찰 결과'] };
}

const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'qa-relay-handoff-checks-'));
const parent = join(repo, '.qa-relay', 'measurements');
await mkdir(parent, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(parent, 'handoff-checks-'));
if (values.output) await mkdir(output);
const result = { startedAt: new Date().toISOString(), windows: release(), aiEnabled: false };
let stack, browser;
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
  await stack.prepare();
  if (values['backend-target']) {
    const snapshot = join(scratch, 'old-backend');
    await mkdir(snapshot);
    const previous = await exportProduct(repo, snapshot, values['backend-target']);
    stack.backendSource = previous.source;
    result.backendSha = previous.sha;
  }
  await prepareDemo(stack);
  await stack.start('backend');
  await stack.start('frontend');
  const board = await stack.request('/api/prs/46', 'Board');
  const report = await stack.request('/api/prs/46/handoff', 'Handoff');
  result.boardChecks = board.checks.map(({ checkId, required, status, evidenceId }) => ({ checkId, required, status, evidenceId }));
  assert.deepEqual(result.boardChecks, definitions);
  assert.deepEqual([report.reviewState, report.unverified, report.summaryMode], ['on_hold', [], 'unavailable']);
  result.report = { reviewState: report.reviewState, unverified: report.unverified, evidenceCount: report.evidence.length };
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  await page.viewport(390, 844);
  await page.send('Network.enable');
  const apiRequests = [];
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) apiRequests.push(url.pathname + url.search);
  });
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=46&view=handoff' });
  await page.waitFor(() => document.querySelector('#view')?.innerText.includes('요약 미제공'));
  result.visibleText = await page.evaluate(() => document.querySelector('#view').innerText);
  const linkIds = await page.evaluate(() => [...document.querySelectorAll('#view a[data-evidence-id]')].map(a => a.dataset.evidenceId));
  result.originalsOpened = [];
  if (values.baseline) {
    assert.doesNotMatch(result.visibleText, /필수|선택 검사|실패|통과/);
    for (const id of linkIds) {
      const original = await openOriginal(page, id);
      result.originalsOpened.push(original);
      if (original.checkId === 'checkout-flow') break;
      await page.evaluate(() => {
        window.testDialogClosed = new Promise(done => document.querySelector('dialog').addEventListener('close', () => done(true), { once: true }));
      });
      await page.key('Escape');
      await page.evaluate(() => window.testDialogClosed);
    }
    assert.ok(result.originalsOpened.some(row => row.checkId === 'checkout-flow' && row.status === '실패'));
  } else {
    const expectedRequests = values['report-first'] ? ['/api/prs', '/api/prs/46/handoff?include=checks'] :
      ['/api/prs', '/api/prs/46', '/api/prs/46/handoff?include=checks'];
    assert.deepEqual(apiRequests, expectedRequests);
    if (values['backend-target']) {
      const boardHref = await page.evaluate(() => {
        const anchors = [...document.querySelectorAll('#view a')];
        return anchors.find(anchor => {
          const url = new URL(anchor.href);
          return url.pathname === '/' && url.searchParams.get('pr') === '46' && [null, 'checks'].includes(url.searchParams.get('view'));
        })?.getAttribute('href');
      });
      assert.ok(boardHref, '이전 서버에서 같은 PR 검사 목록으로 이동');
      result.fallbackBoard = boardHref;
    } else {
      const response = await stack.request('/api/prs/46/handoff?include=checks', 'HandoffWithChecks');
      assert.deepEqual(response.checks, board.checks);
      assert.equal(response.report.reviewState, report.reviewState);
      assert.deepEqual(response.report.evidence, report.evidence);
      result.visibleCheckRows = [];
      for (const item of definitions) {
        const rows = await page.evaluate(id => [...document.querySelectorAll('#view a[data-evidence-id="' + id + '"]')]
          .map(anchor => anchor.closest('tr,li,article')?.innerText).filter(Boolean), item.evidenceId);
        const row = rows.find(text => text.includes(item.checkId) && text.includes(item.required ? '필수' : '선택')
          && text.includes(item.status === 'failed' ? '실패' : '통과'));
        assert.ok(row, '검사와 원본의 연결 ' + item.checkId);
        result.visibleCheckRows.push(row);
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    const original = await openOriginal(page, 'ev-1bd52');
    assert.deepEqual([original.checkId, original.status], ['checkout-flow', '실패']);
    result.originalsOpened.push(original);
    assert.deepEqual(apiRequests.slice(expectedRequests.length), ['/api/evidence/ev-1bd52']);
    if (result.fallbackBoard) {
      await page.key('Escape');
      await page.click('#view a[href="' + result.fallbackBoard + '"]');
      await page.waitFor(() => [...document.querySelectorAll('#view tbody tr')].some(row =>
        ['checkout-flow', '필수', '실패'].every(value => row.innerText.includes(value))));
      result.fallbackFailureVisible = true;
    }
  }
  result.apiRequests = apiRequests;
  if (values['submitted-history']) {
    result.submittedHistory = await inspectSubmittedHistory(stack, page, values['submitted-history']);
  }
  if (values['long-attempt']) {
    result.submittedHistory = await inspectLongSubmittedHistory(stack, page, values['long-attempt'], output);
  }
  result.verified = true;
} finally {
  try { await browser?.close(); }
  finally {
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, verified: Boolean(result.verified) }));
    const dir = await realpath(scratch);
    assert.equal(dirname(dir).toLowerCase(), temp.toLowerCase());
    assert.ok(basename(dir).startsWith('qa-relay-handoff-checks-'));
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
