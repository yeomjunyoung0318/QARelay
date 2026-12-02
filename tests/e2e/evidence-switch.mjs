import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir, release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct } from './local-product.mjs';
import { inspectBusySource, inspectLargeSequence } from './evidence-read-recovery.mjs';
import { inspectHistoryRanks } from './history-ranks.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const initialId = 'ev-unit';
const nextId = 'ev-checkout-blocked';
const link = id => '#view a[data-evidence-id="' + id + '"]';
const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean' }, 'busy-file': { type: 'string' },
  'large-sequence': { type: 'string' }, 'history-ranks': { type: 'string' },
} });
assert.equal(process.platform, 'win32');
if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);
if (values['busy-file']) assert.ok(['before', 'after'].includes(values['busy-file']) && !values.baseline);
if (values['large-sequence']) {
  assert.ok(['before', 'candidate', 'after'].includes(values['large-sequence']) && !values.baseline && !values['busy-file']);
}
if (values['history-ranks']) {
  assert.ok(['before', 'after'].includes(values['history-ranks']) && !values.baseline && !values['busy-file'] && !values['large-sequence']);
}

async function delaySecondSource(stack, requests) {
  // 두 번째 원본의 정상 200 응답이 앞 창의 close 이벤트 뒤 도착하는 상황을 고정한다.
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'GET');
      const path = request.url;
      const upstream = await fetch(stack.origin.backend + path, { signal: AbortSignal.timeout(4000) });
      const body = await upstream.text();
      if (path === '/api/evidence/' + nextId) {
        requests.push({ id: nextId, status: upstream.status, checkId: JSON.parse(body).checkId });
        await pause(100);
      }
      if (!response.destroyed) response.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(body);
    } catch (error) {
      if (!response.destroyed) response.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function switchSource(page, mode) {
  const { caseNumber, sameTask } = mode;
  await page.send('Page.navigate', { url: mode.url + '/?pr=42&switch=' + caseNumber });
  await page.waitFor(id => document.querySelector('#view a[data-evidence-id="' + id + '"]'), initialId);
  await page.click(link(initialId));
  await page.waitFor(id => document.querySelector('dialog[open] #evidence-body p')?.textContent === id, initialId);
  if (sameTask) {
    // 같은 이벤트 루프 회차 안에서 실제 닫기 버튼과 다음 원본 링크의 기본 동작을 사용한다.
    await page.evaluate(selector => {
      document.querySelector('dialog[open] button').click();
      document.querySelector(selector).click();
    }, link(nextId));
  } else {
    await page.key('Escape');
    await page.click(link(nextId));
  }
  // 정상적인 HTTP 지연 100ms가 끝난 뒤에도 로딩 중인지 관찰한다.
  const until = performance.now() + 1200;
  let view;
  do {
    view = await page.evaluate(() => {
      const dialog = document.querySelector('dialog');
      const body = dialog.querySelector('#evidence-body');
      return { open: dialog.open, id: body.querySelector('p')?.textContent ?? null,
        message: Boolean(body.querySelector('.evidence-message')), text: body.innerText,
        rawPath: body.querySelector('a')?.getAttribute('href') ?? null };
    });
    if (view.rawPath === '/api/evidence/' + nextId && view.message) break;
    await pause(40);
  } while (performance.now() < until);
  return { action: sameTask ? 'close-button-and-next-link-in-one-task' : 'escape-and-click',
    open: view.open, id: view.id, displayed: view.message && view.id === nextId,
    rawPath: view.rawPath, pending: view.open && view.text === '원본을 불러오는 중입니다.' };
}

const repo = resolve('.');
const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'qa-relay-source-switch-'));
const parent = join(repo, '.qa-relay', 'measurements');
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, 'source-switch-'));
const result = { startedAt: new Date().toISOString(), windows: release() };
let stack, browser, proxy;
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
  await stack.prepare();
  stack.env.QA_AI_ENABLED = '0';
  await stack.start('backend');
  if (!values['busy-file'] && !values['large-sequence'] && !values['history-ranks']) {
    Object.assign(result, { secondResponseDelayMs: 100, observationWindowMs: 1200, cases: [], upstream: [] });
    proxy = await delaySecondSource(stack, result.upstream);
    stack.env.QA_BACKEND_URL = 'http://127.0.0.1:' + proxy.address().port;
  }
  await stack.start('frontend');
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  if (values['busy-file']) {
    result.observation = await inspectBusySource(stack, browser.page, values['busy-file']);
  } else if (values['large-sequence']) {
    result.observation = await inspectLargeSequence(stack, browser.page, values['large-sequence']);
  } else if (values['history-ranks']) {
    result.observation = await inspectHistoryRanks(stack, browser.page, values['history-ranks']);
  } else {
    for (const [caseNumber, sameTask] of [false, true].entries()) {
      result.cases.push(await switchSource(browser.page, { caseNumber, sameTask, url: stack.origin.frontend }));
    }
    assert.ok(result.upstream.length > 0);
    assert.ok(result.upstream.every(row => row.status === 200 && row.checkId === 'checkout-flow'));
    if (values.baseline) assert.ok(result.cases.some(row => row.pending), '전환 후 미표시 상태가 관찰되지 않았습니다.');
    else assert.ok(result.cases.every(row => row.displayed && row.rawPath === '/api/evidence/' + nextId));
  }
  result.verified = true;
} catch (error) {
  result.error = error.message;
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    if (proxy) { proxy.closeAllConnections(); await new Promise(done => proxy.close(done)); }
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, cases: result.cases, verified: Boolean(result.verified) }));
    const dir = await realpath(scratch);
    assert.equal(dirname(dir).toLowerCase(), temp.toLowerCase());
    assert.ok(basename(dir).startsWith('qa-relay-source-switch-'));
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
