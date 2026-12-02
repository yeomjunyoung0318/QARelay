import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { initialScreen } from './board-journey.mjs';
import { boardPath, checkBoard, compareProxyAndChrome, observeBrowserRequests, oldSource,
  rerunPath, targetSha } from './board-transfer-observer.mjs';
import { measureChecksFirst } from './checks-first-screen.mjs';
import { measureReportRerunRead } from './report-rerun-read.mjs';
import { readRerunContract } from './rerun-response-contract.mjs';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { command, exportProduct, loadJson, LocalProduct, roundMs, within } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, baseline: { type: 'boolean', default: false },
  'trace-proxy': { type: 'boolean', default: false }, transfer: { type: 'string' }, output: { type: 'string' },
  'checks-first': { type: 'string' }, 'report-rerun-read': { type: 'string' }, 'rerun-response': { type: 'string' },
  'backend-target': { type: 'string' },
} });
assert.equal(process.platform, 'win32');
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/);
const mode = values.transfer;
assert.ok(mode === undefined || ['measured', 'screen'].includes(mode), '--transfer에는 measured 또는 screen을 지정하세요.');
assert.ok(!mode || (!values.baseline && !values['trace-proxy']), '전송 인수 모드가 계측 설정을 결정합니다.');
const checksFirst = values['checks-first'];
const reportRerunRead = values['report-rerun-read'];
const rerunResponse = values['rerun-response'];
const variant = checksFirst ?? reportRerunRead ?? rerunResponse;
if (variant !== undefined) {
  assert.equal([checksFirst, reportRerunRead, rerunResponse].filter(value => value !== undefined).length, 1);
  assert.ok(['before', 'after', 'previous-server'].includes(variant));
  assert.ok(!mode && !values.baseline && !values['trace-proxy']);
}
assert.equal(variant === 'previous-server', values['backend-target'] !== undefined);
if (values['backend-target'] !== undefined) assert.match(values['backend-target'], /^[a-f0-9]{7,40}$/);
const repo = resolve('.');
const temp = await realpath(mode ? join(process.env.SystemRoot, 'Temp') : tmpdir());
const parent = join(repo, '.qa-relay/measurements');
await mkdir(parent, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(parent, 'report-open-'));
if (values.output) await mkdir(output);
const scratch = await mkdtemp(join(temp, 'qa-relay-report-open-'));
const started = performance.now();
const result = { startedAt: new Date().toISOString(), windows: release(), reports: {} };
let stack, browser, network, fixture, getBytes, historyStartedMs, rerunContract;
const proxyTrace = mode === 'measured' || values['trace-proxy'];
const expectedSteps = rerunResponse ? ['preparation', 'report49', 'report48', 'checks48-and-history', 'cleanup']
  : ['preparation', 'report49', 'report48', 'history', 'previousSource', 'rerun',
  ...(mode === 'measured' ? ['compareBytes'] : []), 'cleanup'];
if (mode || rerunResponse) {
  result.mode = mode ?? 'rerun-response';
  result.instrumentation = { proxyObserver: proxyTrace, chromeNetwork: Boolean(rerunResponse) || mode === 'measured', backendTracing: false,
    aiEnabled: false, samples: 1, automaticRetries: 0 };
  result.steps = Object.fromEntries(expectedSteps.map(name => [name, { status: 'not_run' }]));
}

async function step(name, work) {
  if (!mode && !rerunResponse) return work();
  const start = performance.now();
  try {
    const observed = await work();
    result.steps[name] = { status: 'passed', ms: roundMs(performance.now() - start) };
    return observed;
  } catch (error) {
    result.steps[name] = { status: 'failed', ms: roundMs(performance.now() - start), error: error.message };
    throw error;
  }
}

async function prepare() {
  const { source, sha } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  result.backendSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'product');
  if (values['backend-target']) {
    const previous = join(scratch, 'previous-backend');
    await mkdir(previous);
    const backend = await exportProduct(repo, previous, values['backend-target']);
    stack.backendSource = backend.source;
    result.backendSha = backend.sha;
  }
  if (variant) rerunContract = await readRerunContract(source, stack.backendSource);
  if (rerunResponse) {
    assert.equal(rerunContract.query, rerunResponse !== 'before');
    assert.equal(rerunContract.compact, rerunResponse === 'after');
    assert.ok(rerunContract.preflight && rerunContract.checks && rerunContract.conditional);
  }
  await stack.prepare();
  const configs = join(scratch, 'prs');
  command(python, ['tests/e2e/report_history_fixture.py', stack.evidence, configs], repo);
  Object.assign(stack.env, { QA_AI_ENABLED: '0', QA_ADDITIONAL_DEMOS_DIR: configs });
  if (mode || variant) {
    delete stack.env.NODE_OPTIONS;
    delete stack.env.QA_TEST_PROXY_TRACE;
    stack.env.QA_OTLP_DIR = '';
    assert.ok(Object.values(stack.ports).every(port => ![4173, 4174].includes(port)));
    if (mode === 'measured') fixture = JSON.parse(await readFile(join(source, 'backend/examples/re29-board-transfer.json'), 'utf8')).fixture;
  }
  const backend = await stack.start('backend');
  if (proxyTrace) {
    stack.env.QA_TEST_PROXY_TRACE = join(scratch, 'proxy.jsonl');
    await writeFile(stack.env.QA_TEST_PROXY_TRACE, '');
    const observer = join(repo, 'tests/e2e/history-stream-observer.cjs').replaceAll('\\', '/');
    stack.env.NODE_OPTIONS = [stack.env.NODE_OPTIONS, '--require "' + observer + '"'].filter(Boolean).join(' ');
  }
  const frontend = await stack.start('frontend');
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  if (mode || variant) result.environment = { node: process.version, python: command(python, ['--version']), ports: stack.ports,
    pids: { backend, frontend, chrome: browser.child.processHandle.pid }, isolatedProfile: true, freshDatabase: true };
  if (mode !== 'screen') network = await observeBrowserRequests(browser.page, stack.origin.frontend,
    mode === 'measured' || Boolean(rerunResponse), rerunResponse ? output : undefined);
}

async function openReport(number) {
  const page = browser.page;
  const marker = network?.items.length;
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
  result.reports[number] = { view, readyMs };
  assert.deepEqual(view, { review: '검토 가능', checks: ['통과', '통과', '실패', '건너뜀'], sha: targetSha });
  if (!network) return;
  const items = network.items.slice(marker);
  const requests = await Promise.all(items.map(async item => (await network.body(item)).summary));
  const historyRows = requests.reduce((sum, row) => sum + row.historyRows, 0);
  const boardGets = items.filter(({ info }) => info.method === 'GET' && info.path === '/api/prs/' + number).length;
  Object.assign(result.reports[number], { requests, historyRows, boardGets, bytes: requests.reduce((sum, row) => sum + row.bytes, 0) });
  assert.equal(historyRows, values.baseline ? (number === 48 ? 2052 : 4) : 0);
  const path = '/api/prs/' + number + '/handoff?include=checks';
  assert.ok(requests.some(row => row.path === path));
  if (mode === 'measured' || reportRerunRead || rerunResponse) assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['GET', '/api/prs'], ['GET', path]]);
}

function historySample(info) {
  const snapshot = { ...info };
  // 기존 명령의 이력 시각은 이력 탭을 열기 직전부터, 전송 인수는 첫 보고서 관찰 시작부터 센다.
  if (!mode) for (const key of ['requestMs', 'headersMs', 'lastChunkMs', 'terminalMs']) {
    if (snapshot[key] !== undefined) snapshot[key] = roundMs(snapshot[key] - historyStartedMs);
  }
  return snapshot;
}

async function openHistory() {
  const page = browser.page;
  const marker = network?.items.length;
  historyStartedMs = network?.elapsed();
  await page.click('#history-nav');
  const view = await page.waitFor(id => {
    const link = document.querySelector('#view details a[data-evidence-id="' + id + '"]');
    if (!link?.getClientRects().length) return false;
    return { count: document.querySelector('#view > p')?.innerText, groups: document.querySelectorAll('#view details').length,
      sha: document.querySelector('#head-sha').textContent, previousRow: link.closest('li').innerText };
  }, oldSource);
  result.history = { view };
  if (mode) {
    assert.equal(view.sha, targetSha);
    assert.match(view.count, /수신 이벤트 2052건/);
    assert.match(view.previousRow, /이전 SHA/);
  }
  if (!network) return;
  const requests = [];
  let rows = 0;
  for (const item of network.items.slice(marker)) {
    const body = await network.body(item);
    rows += body.summary.historyRows;
    requests.push(body.summary);
    if (item.info.path === boardPath && item.info.method === 'GET') {
      result.historyTransfer = historySample(item.info);
      if (mode === 'measured') {
        result.history.board = checkBoard(body, fixture);
        getBytes = body.bytes;
      }
    }
  }
  result.history.requests = requests;
  assert.equal(rows, 2052);
  assert.ok(result.historyTransfer);
}

async function openPreviousSource() {
  const page = browser.page;
  const selector = '#view details a[data-evidence-id="' + oldSource + '"]';
  const marker = network?.items.length;
  await page.click(selector);
  const original = await sourceDialog(page);
  const path = '/api/evidence/' + oldSource;
  assert.deepEqual([original.id, original.href, original.facts.PR, original.facts.SHA, original.facts['관찰 결과']],
    [oldSource, path, '#48', '1'.padStart(40, '0'), '통과']);
  Object.assign(result.history, { sourceId: original.id, sourceSha: original.facts.SHA, displayedSource: original });
  if (mode === 'measured') {
    const items = network.items.slice(marker);
    assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['GET', path]]);
    const body = await network.body(items[0]);
    const input = JSON.parse(await readFile(join(stack.evidence, oldSource + '.json'), 'utf8'));
    assert.deepEqual(body.value, input);
    assert.equal(body.bytes.length, fixture.oldSourceBytes);
    result.history.originalResponse = { bytes: body.bytes.length, sha256: items[0].info.sha256, value: body.value };
  }
  if (mode) {
    await page.key('Escape');
    await page.waitFor(() => !document.querySelector('dialog[open]'));
  }
}

async function rerunOnce() {
  const page = browser.page;
  const marker = network?.items.length;
  const before = await page.evaluate(() => document.querySelector('#rerun-feedback').innerText.trim());
  assert.equal(before, '');
  await page.click('#rerun');
  const view = await page.waitFor(() => {
    const feedback = document.querySelector('#rerun-feedback');
    if (!feedback?.innerText.trim() || document.querySelector('#rerun').getAttribute('aria-disabled') === 'true') return false;
    return { message: feedback.innerText, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').innerText, count: document.querySelector('#view > p')?.innerText,
      retryLink: !!feedback.querySelector('a') };
  });
  result.rerun = { view };
  assert.equal(view.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 2,052건입니다.');
  assert.deepEqual([view.sha, view.review, view.retryLink], [targetSha, '검토 가능', false]);
  assert.match(view.count, /수신 이벤트 2052건/);
  if (!network) {
    await page.capture(join(output, 'windows-pr48-rerun.png'));
    return;
  }
  const items = network.items.slice(marker);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['POST', rerunPath]]);
  assert.deepEqual(JSON.parse(items[0].info.requestBody), { expectedHeadSha: view.sha });
  const body = await network.body(items[0]);
  const board = checkBoard(body, fixture);
  assert.ok(getBytes.equals(body.bytes), '이력 GET과 재실행 POST의 실제 응답 바이트가 다릅니다.');
  const rawBody = 'pr48-board.json.gz';
  await writeFile(join(output, rawBody), gzipSync(body.bytes), { flag: 'wx' });
  Object.assign(result.rerun, { board, request: items[0].info, rawBody, identicalToHistoryGet: true });
}

async function cleanup() {
  const errors = [], child = browser?.child;
  try { await browser?.close(); } catch (error) {
    if (error.message !== '브라우저 연결 종료' || !child || await child.closed !== 0) errors.push(error);
  }
  try { await stack?.close(); } catch (error) { errors.push(error); }
  if (stack?.env.QA_TEST_PROXY_TRACE) {
    try {
      result.proxy = (await readFile(stack.env.QA_TEST_PROXY_TRACE, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    } catch (error) { errors.push(error); }
  }
  const path = await realpath(scratch);
  assert.equal(dirname(path).toLowerCase(), temp.toLowerCase());
  assert.ok(basename(path).startsWith('qa-relay-report-open-'));
  await rm(path, { recursive: true, maxRetries: 5, retryDelay: 200 });
  if (errors.length) throw new Error(errors.map(error => error.message).join(' / '));
  if (mode || variant) result.cleanup = { chromeExit: child ? await child.closed : null, releasedPorts: stack?.ports, tempRemoved: true };
}

try {
  await step('preparation', prepare);
  if (checksFirst) {
    result.checksFirst = { variant: checksFirst };
    await measureChecksFirst(stack, browser.page, network, result.checksFirst, rerunContract);
    if (checksFirst === 'after') {
      const ctx = { browser, stack, source: stack.run.source, output, baseline: await stack.board() };
      const demo = await loadJson(join(ctx.source, 'contracts/examples/demo.json'));
      assert.deepEqual(ctx.baseline.pr, demo.pr);
      assert.deepEqual(ctx.baseline.history, demo.initialEvents);
      const rows = await initialScreen(ctx, network);
      assert.equal(ctx.firstChecks.shape, 'CheckOverview');
      result.checksFirst.pr42 = { rows, ...ctx.firstChecks };
    }
  } else if (reportRerunRead || rerunResponse) {
    result.reportRerunRead = { variant };
    for (const number of [49, 48]) {
      await step('report' + number, async () => {
        await openReport(number);
        result.reportRerunRead['pr' + number] = await measureReportRerunRead(stack, browser.page, network, number,
          reportRerunRead ?? 'after', rerunContract, Boolean(rerunResponse));
      });
    }
    if (rerunResponse) {
      result.checksFirst = { variant: 'after' };
      await step('checks48-and-history', () => measureChecksFirst(stack, browser.page, network, result.checksFirst, rerunContract, true));
    }
  } else {
    for (const number of [49, 48]) await step('report' + number, () => openReport(number));
    await step('history', openHistory);
    await step('previousSource', openPreviousSource);
    if (mode) await step('rerun', rerunOnce);
  }
} catch (error) {
  result.error = error.message;
  // 화면의 7초 실패를 보존한 뒤 이미 보낸 요청의 종결만 관찰한다.
  const large = network?.items.findLast(item => [boardPath, rerunPath].includes(item.info.path.split('?')[0]));
  if (large && !large.info.terminal) {
    if (large.info.path === boardPath) result.historyAtDeadline = historySample(large.info);
    else result.rerunAtDeadline = { ...large.info };
    try { await within(large.done.promise, 10000, '큰 응답 종결 미관찰'); }
    catch (reason) { result.historyObservation = reason.message; }
  }
  if (large?.info.path === boardPath) result.historyTransfer = historySample(large.info);
  if (browser?.page) {
    try {
      result.lastView = await browser.page.evaluate(() => ({
        url: location.pathname + location.search, status: document.querySelector('#page-status')?.innerText,
        feedback: document.querySelector('#rerun-feedback')?.innerText, groups: document.querySelectorAll('#view details').length,
        firstSources: [...document.querySelectorAll('#view a[data-evidence-id]')].slice(0, 8).map(link => link.dataset.evidenceId),
      }));
    } catch (reason) { result.lastViewError = reason.message; }
  }
} finally {
  if ((mode === 'measured' || variant) && network) result.chromeRequests = network.items.map(item => item.info);
  try { await step('cleanup', cleanup); } catch (error) { result.cleanupError = error.message; }
  if (!result.error && !result.cleanupError && mode === 'measured') {
    try {
      result.comparisons = await step('compareBytes', () => compareProxyAndChrome(result.proxy, result.chromeRequests, fixture));
    } catch (error) { result.error = error.message; }
  }
  result.verified = !result.error && !result.cleanupError;
  result.finishedAt = new Date().toISOString();
  if (mode || rerunResponse) {
    result.elapsedMs = roundMs(performance.now() - started);
    result.counts = Object.fromEntries(['passed', 'failed', 'skipped', 'not_run']
      .map(status => [status, Object.values(result.steps).filter(item => item.status === status).length]));
  }
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ output, verified: result.verified, counts: result.counts, error: result.error, cleanupError: result.cleanupError }));
  if (!result.verified) process.exitCode = 1;
}
