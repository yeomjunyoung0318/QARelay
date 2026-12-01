import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean', default: false },
} });
assert.equal(process.platform, 'win32');
if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);

async function checkFeedback(stack, page, row, network) {
  const path = '/api/prs/' + row.pr;
  const url = stack.origin.frontend + '/?pr=' + row.pr;
  if (await page.evaluate(() => location.href) !== url) {
    await page.send('Page.navigate', { url });
    await page.waitFor(n => document.querySelector('#pr-number')?.innerText === 'PR #' + n
      && document.querySelector('tbody tr'), row.pr);
  }
  const before = await stack.request(path, 'Board');
  await page.tabTo('#rerun');
  // 버튼을 연속으로 눌렀을 때 이전 알림을 새 응답으로 읽지 않도록 DOM의 한 요청 주기를 지켜본다.
  await page.evaluate(() => {
    const button = document.querySelector('#rerun');
    window.rerunFinished = false;
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.oldValue === 'true') && !button.hasAttribute('aria-disabled')) {
        window.rerunFinished = true;
        observer.disconnect();
      }
    });
    observer.observe(button, { attributes: true, attributeFilter: ['aria-disabled'], attributeOldValue: true });
  });
  network.length = 0;
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  }
  try {
    await page.waitFor(() => window.rerunFinished);
  } catch (error) {
    row.requests = [...network];
    row.lastFeedback = await page.evaluate(() => document.querySelector('#rerun-feedback')?.innerText);
    throw error;
  }
  const display = await page.evaluate(() => {
    const feedback = document.querySelector('#rerun-feedback');
    return { message: feedback.innerText, role: feedback.getAttribute('role'), focused: document.activeElement.id };
  });
  const after = await stack.request(path, 'Board');
  const previous = new Set(before.history.map(event => event.eventId));
  const added = after.history.filter(event => !previous.has(event.eventId)).map(event => event.eventId);
  Object.assign(row, { previousCount: before.history.length, currentCount: after.history.length,
    added, requests: [...network], ...display });
  assert.deepEqual(row.requests, ['POST /api/demo/prs/' + row.pr + '/rerun']);
  assert.equal(row.focused, 'rerun');
  assert.equal(row.role, 'status');
  assert.ok(row.message);
  assert.equal(added.length, row.expectedNew);
  assert.equal(after.history.length, row.expectedTotal);
  if (!values.baseline) {
    assert.match(row.message, row.expectedNew ? /1건/ : /0건|없습니다/);
    assert.ok(row.message.includes('이력 ' + row.expectedTotal + '건'), row.message);
  }
}

async function main() {
  const parent = await realpath(tmpdir());
  const scratch = await mkdtemp(join(parent, 'qa-relay-feedback-'));
  const measurements = join(repo, '.qa-relay', 'measurements');
  await mkdir(measurements, { recursive: true });
  const output = await mkdtemp(join(measurements, 'rerun-feedback-'));
  const result = { startedAt: new Date().toISOString(), platform: 'Win32NT', baseline: values.baseline, cases: [
    { name: '첫 재실행', pr: 42, expectedNew: 1, expectedTotal: 9 },
    { name: '같은 재실행 반복', pr: 42, expectedNew: 0, expectedTotal: 9 },
    { name: '재실행 이벤트가 없는 PR', pr: 44, expectedNew: 0, expectedTotal: 0 },
  ] };
  for (const row of result.cases) row.outcome = 'not_run';
  let stack, browser;
  try {
    const { sha, source } = await exportProduct(repo, scratch, values.target);
    result.codeSha = sha;
    const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
    stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
    await stack.prepare();
    const fixtures = join(scratch, 'prs');
    await mkdir(fixtures);
    const pr = { number: 44, title: '로컬 검사 인수', headSha: sha, requiredChecks: ['contracts'] };
    await writeFile(join(fixtures, '44.json'), JSON.stringify({ schemaVersion: 1, pr, initialEvents: [], rerunEvents: [] }));
    stack.env.QA_ADDITIONAL_DEMOS_DIR = fixtures;
    stack.env.QA_AI_ENABLED = '0';
    await stack.start('backend');
    await stack.start('frontend');
    browser = new WindowsBrowser(stack);
    result.browser = (await browser.open()).browser;
    const page = browser.page;
    const network = [];
    page.events.on('Network.requestWillBeSent', ({ request }) => {
      const url = new URL(request.url);
      if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) network.push(request.method + ' ' + url.pathname);
    });
    await page.send('Network.enable');
    for (const row of result.cases) {
      row.outcome = 'failed';
      await checkFeedback(stack, page, row, network);
      row.outcome = 'passed';
    }
    result.distinctMessages = new Set(result.cases.map(row => row.message)).size;
    assert.equal(result.distinctMessages, values.baseline ? 1 : 3);
    result.verified = true;
  } catch (error) {
    result.error = error.message;
    throw error;
  } finally {
    try { await browser?.close(); }
    finally {
      await stack?.close();
      result.finishedAt = new Date().toISOString();
      await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
      console.log(JSON.stringify({ output, verified: Boolean(result.verified), distinctMessages: result.distinctMessages }));
      const dir = await realpath(scratch);
      assert.equal(dirname(dir).toLowerCase(), parent.toLowerCase());
      assert.ok(basename(dir).startsWith('qa-relay-feedback-'));
      await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

await main();
