import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertPortsClosed, command, exportProduct, LocalProduct, roundMs, within } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';
import { observeApi, visibleOriginal } from './ci-handoff-screen.mjs';
import { boardPath, closeSource, fixture, inspectReport, navigate, openSource, publish, save, title } from './pr-target-state.mjs';
import { verifyRerunGuard } from './pr-target-guard.mjs';
import { verifyReportRerun } from './report-rerun.mjs';
import { readRerunContract } from './rerun-response-contract.mjs';
import { downloadAReport, visitCurrentReport, readSavedReportOffline } from './saved-handoff.mjs';
import { measureStaleRerun } from './pr-target-stale-tab.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: { target: { type: 'string' }, output: { type: 'string' },
  guard: { type: 'boolean', default: false }, 'report-rerun': { type: 'boolean', default: false },
  'save-report': { type: 'boolean', default: false }, 'compare-enter': { type: 'boolean', default: false },
  'legacy-backend': { type: 'string' }, 'rerun-response': { type: 'string' } } });
const reportRerun = values['report-rerun'];
const rerunOnly = values.guard || reportRerun;
const saveReport = values['save-report'];
assert.ok(!(saveReport && rerunOnly), '보고서 저장 검증은 독립 모드입니다.');
assert.ok(!values['compare-enter'] || saveReport, 'Enter 계측에는 --save-report가 필요합니다.');
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/, '--target에 검증할 로컬 제품 SHA를 지정하세요.');
if (values['legacy-backend']) {
  assert.ok(rerunOnly, '--legacy-backend에는 재실행 검증 모드를 지정하세요.');
  assert.match(values['legacy-backend'], /^[a-f0-9]{7,40}$/);
}
if (values['rerun-response']) {
  assert.ok(rerunOnly);
  assert.equal(values['rerun-response'] === 'previous-server', Boolean(values['legacy-backend']));
}
const backendControl = { entry: fileURLToPath(new URL('interruptible-backend.py', import.meta.url)), stdin: 'pipe' };
const phases = ['preparation', 'product', 'observation', 'cleanup'];
const citation = id => '#view section:nth-of-type(1) h4:last-of-type + ul a[data-evidence-id="' + id + '"]';
const sourceLink = id => 'a[data-evidence-id="' + id + '"]';
const trusted = (headSha, requiredChecks) => ({ number: 50, title, headSha, requiredChecks });
const config = (pr, rerunEvents = []) => ({ schemaVersion: 1, pr, initialEvents: [], rerunEvents });

async function stopBackend(stack) {
  const child = stack.children.get('backend');
  const pid = child.processHandle.pid;
  child.processHandle.stdin.end('stop\n');
  const exit = await within(child.closed, 7000, '검증 소유 백엔드 정상 종료 시간 초과');
  assert.equal(exit, 0, child.output());
  stack.children.delete('backend');
  await assertPortsClosed({ backend: stack.ports.backend });
  return { pid, exit, port: stack.ports.backend };
}

async function run(output) {
  const started = performance.now();
  const record = { origin: '로컬 합성 (synthetic local)', startedAt: new Date().toISOString(), samples: 1, steps: [] };
  const env = { http: [] };
  let temp, stack, browser, page, oldTab, api, prA, prB, cases, configFile, savedUrl, priorReport, partial, dbId, blocked;
  let downloaded, contract;
  const databaseId = async () => {
    const info = await stat(stack.env.QA_DB_PATH, { bigint: true });
    return { file: basename(stack.env.QA_DB_PATH), device: String(info.dev), inode: String(info.ino) };
  };
  async function step(phase, name, work) {
    if (blocked && phase !== 'cleanup') {
      record.steps.push({ phase, name, status: 'not_run', blockedBy: blocked });
      return;
    }
    const begin = performance.now();
    try {
      const observed = await work();
      record.steps.push({ phase, name, status: 'passed', durationMs: roundMs(performance.now() - begin), observed });
    } catch (error) {
      blocked ??= name;
      const message = String(error.message).replaceAll(env.scratch ?? '<temp>', '<임시 폴더>').replaceAll(repo, '<저장소>');
      record.steps.push({ phase, name, status: 'failed', durationMs: roundMs(performance.now() - begin), error: message });
      console.error(name, message);
    }
  }
  const revisit = async (current, history, review, time) => {
    await navigate(page, savedUrl);
    const report = await inspectReport(page, api, prB, current, history, review, time);
    assert.equal(report.url, savedUrl);
    return report;
  };
  await step('preparation', 'isolated-windows-product', async () => {
    assert.equal(process.platform, 'win32');
    temp = await realpath(join(process.env.SystemRoot, 'Temp'));
    env.scratch = await mkdtemp(join(temp, 'qa-relay-pr50-'));
    const product = await exportProduct(repo, env.scratch, values.target);
    env.source = product.source;
    record.productSha = product.sha;
    if (saveReport) record.mode = 'save-report';
    env.python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
    prA = trusted(command('git', ['rev-parse', product.sha + '^1'], repo), ['contracts']);
    prB = trusted(product.sha, ['contracts', 'unit-tests']);
    assert.notEqual(prA.headSha, prB.headSha);
    cases = fixture(prA.headSha, prB.headSha);
    record.configured = { A: config(prA), B: config(prB, [cases.bRerun.event]) };
    stack = new LocalProduct(env, 'pr50');
    if (rerunOnly) {
      record.mode = reportRerun ? 'report-rerun' : 'conditional-rerun';
      record.backendSha = product.sha;
      if (values['legacy-backend']) {
        const archive = join(env.scratch, 'legacy');
        await mkdir(archive);
        const previous = await exportProduct(repo, archive, values['legacy-backend']);
        assert.notEqual(previous.sha, product.sha);
        stack.backendSource = previous.source;
        record.backendSha = previous.sha;
      }
      contract = await readRerunContract(env.source, stack.backendSource, values['rerun-response']);
    }
    await stack.prepare();
    assert.ok(Object.values(stack.ports).every(port => ![4173, 4174].includes(port)));
    const demos = join(stack.dir, 'boards');
    await mkdir(demos);
    configFile = join(demos, 'pr-50.json');
    await save(configFile, record.configured.A);
    Object.assign(stack.env, { QA_ADDITIONAL_DEMOS_DIR: demos, QA_AI_ENABLED: '1', QA_OTLP_DIR: '' });
    const ai = await stack.start('ai'), backend = await stack.start('backend', backendControl);
    const frontend = await stack.start('frontend');
    dbId = await databaseId();
    const empty = await stack.request(boardPath, 'Board');
    assert.deepEqual(empty.pr, prA);
    assert.deepEqual(empty.history, []);
    browser = new WindowsBrowser(stack);
    const chrome = await browser.open();
    assert.match(chrome.browser, /^(Headless)?Chrome\//);
    oldTab = browser.page;
    if (!rerunOnly && !saveReport) {
      page = await browser.newBlankPage();
      await page.send('Page.enable');
      await page.viewport(1440, 1000);
      api = await observeApi(page, stack.origin.frontend);
    }
    return { windows: release(), node: process.version, python: command(env.python, ['--version']), ...chrome,
      ports: stack.ports, pids: { frontend, backend, ai }, database: dbId, initialHistory: empty.history.length };
  });
  const firstScreen = saveReport ? 'keyboard-download-of-visible-a-report' :
    reportRerun ? 'open-a-report' : (values.guard ? 'open-a-board' : 'a-reviewable-report-and-original');
  await step(rerunOnly ? 'preparation' : 'product', firstScreen, async () => {
    const receipt = await publish(stack, cases.a);
    const checksUrl = stack.origin.frontend + '/?pr=50';
    if (saveReport) {
      downloaded = await downloadAReport(browser, stack, prA, cases.a, checksUrl + '&view=handoff', output, values['compare-enter']);
      return { receipt, ...downloaded.observed };
    }
    const oldUrl = reportRerun ? checksUrl + '&view=handoff' : checksUrl;
    await navigate(oldTab, oldUrl);
    await oldTab.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha &&
      document.querySelector('#review-state')?.innerText === '검토 가능' && document.querySelector('#view tbody a'), prA.headSha);
    if (rerunOnly) return { receipt, url: oldUrl, displayedSha: prA.headSha };
    await navigate(page, checksUrl);
    await page.waitFor(() => document.querySelector('#handoff-nav')?.getAttribute('href')?.includes('pr=50'));
    await page.click('#handoff-nav');
    priorReport = await inspectReport(page, api, prA, [cases.a], [cases.a], 'reviewable', cases.a.event.observedAt);
    savedUrl = priorReport.url;
    assert.equal(new URL(savedUrl).origin, stack.origin.frontend);
    await page.capture(join(output, 'windows-pr50-a-report.png'));
    const original = await openSource(page, api, citation(cases.a.source.id), cases.a.source);
    await page.click('#evidence-body a');
    assert.deepEqual((await visibleOriginal(page, original.href)).value, cases.a.source);
    return { receipt, report: priorReport, original, originalJsonVisible: true };
  });
  await step('preparation', 'restart-only-owned-backend', async () => {
    const frontend = stack.children.get('frontend').processHandle.pid, ai = stack.children.get('ai').processHandle.pid;
    const stopped = await stopBackend(stack);
    await save(join(stack.evidence, cases.bRerun.source.id + '.json'), cases.bRerun.source);
    await save(configFile, record.configured.B);
    const backend = await stack.start('backend', backendControl);
    assert.notEqual(backend, stopped.pid);
    assert.deepEqual(await databaseId(), dbId);
    assert.deepEqual([stack.children.get('frontend').processHandle.pid, stack.children.get('ai').processHandle.pid], [frontend, ai]);
    return { stopped, backend, port: stack.ports.backend, database: dbId, unchangedPids: { frontend, ai } };
  });
  if (saveReport) {
    await step('product', 'same-report-url-after-switch-to-b', () => visitCurrentReport(oldTab, stack, prB, cases, downloaded, output));
    await step('preparation', 'stop-services-before-offline-read', async () => {
      const backend = await stopBackend(stack);
      const ports = await stack.close();
      return { backend, releasedPorts: ports, liveProductProcesses: stack.children.size };
    });
    await step('product', 'read-downloaded-a-report-offline', () => readSavedReportOffline(downloaded));
  } else if (reportRerun) {
    await verifyReportRerun({ step, page: oldTab, stack, prA, prB, cases, output, contract });
  } else if (values.guard) {
    await verifyRerunGuard({ step, page: oldTab, stack, prA, prB, cases, output, record, contract });
  } else {
    await step('product', 'b-new-head-held', async () => revisit([], [cases.a], 'on_hold'));
    await step('product', 'b-first-required-check', async () => {
      const receipt = await publish(stack, cases.bFirst);
      partial = await revisit([cases.bFirst], [cases.a, cases.bFirst], 'on_hold', cases.bFirst.event.observedAt);
      return { receipt, report: partial };
    });
    await step('product', 'later-a-event-only-in-history', async () => {
      assert.ok(Date.parse(cases.lateA.event.observedAt) > Date.parse(cases.bSecond.event.observedAt));
      const receipt = await publish(stack, cases.lateA);
      const report = await revisit([cases.bFirst], [cases.a, cases.bFirst, cases.lateA], 'on_hold', cases.bFirst.event.observedAt);
      for (const field of ['sha', 'review', 'reviewedAt', 'scope', 'unverified', 'citations', 'checks', 'summary']) {
        assert.deepEqual(report[field], partial[field], field);
      }
      await page.click('#history-nav');
      const historyRow = await page.waitFor(id => {
        const row = document.querySelector('li a[data-evidence-id="' + id + '"]')?.closest('li');
        return row?.getClientRects().length && row.innerText;
      }, cases.lateA.source.id);
      assert.ok(historyRow.includes('이전 SHA') && historyRow.includes(cases.lateA.event.eventId));
      const lateOriginal = await openSource(page, api, sourceLink(cases.lateA.source.id), cases.lateA.source);
      await closeSource(page);
      const firstOriginal = await openSource(page, api, sourceLink(cases.a.source.id), cases.a.source);
      await closeSource(page);
      return { receipt, report, historyRow, lateOriginal, firstOriginal };
    });
    await step('product', 'b-reviewable-at-saved-report-address', async () => {
      const receipt = await publish(stack, cases.bSecond);
      const report = await revisit([cases.bFirst, cases.bSecond], [cases.a, cases.bFirst, cases.lateA, cases.bSecond],
        'reviewable', cases.bSecond.event.observedAt);
      await page.capture(join(output, 'windows-pr50-b-report.png'));
      const originals = [];
      for (const { source } of [cases.bFirst, cases.bSecond]) {
        originals.push(await openSource(page, api, citation(source.id), source));
        await closeSource(page);
      }
      const visible = await page.evaluate(() => document.querySelector('#view').innerText);
      return { receipt, report, originals, savedAddress: savedUrl, sameAddress: savedUrl === report.url,
        addressParameters: [...new URL(savedUrl).searchParams.keys()], priorShaInReport: visible.includes(prA.headSha),
        priorSourceInReport: visible.includes(cases.a.source.id), previousShaInLinks: report.controls.some(c => c.target?.includes(prA.headSha)) };
    });
    await step('observation', 'rerun-from-unrefreshed-a-tab', async () => measureStaleRerun(oldTab, stack, prA.headSha, cases.bRerun));
  }
  await step('cleanup', 'close-owned-resources', async () => {
    const errors = [], child = browser?.child;
    try { await browser?.close(); } catch (error) {
      if (error.message !== '브라우저 연결 종료' || !child || await child.closed !== 0) errors.push(error);
    }
    page?.socket.close();
    let backend;
    try { if (stack?.children.has('backend')) backend = await stopBackend(stack); } catch (error) { errors.push(error); }
    try { await stack?.close(); } catch (error) { errors.push(error); }
    if (env.scratch) {
      try {
        const actual = await realpath(env.scratch);
        assert.equal(dirname(actual).toLowerCase(), temp.toLowerCase());
        assert.match(basename(actual), /^qa-relay-pr50-[a-z0-9]+$/i);
        await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 200 });
      } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new Error(errors.map(error => error.message).join(' / '));
    return { chromeExit: child ? await child.closed : null, backend, releasedPorts: stack?.ports, tempRemoved: !!env.scratch };
  });
  record.finishedAt = new Date().toISOString();
  record.elapsedMs = roundMs(performance.now() - started);
  record.counts = Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(['passed', 'failed', 'skipped', 'not_run']
    .map(status => [status, record.steps.filter(row => row.phase === phase && row.status === status).length]))]));
  record.manualSubmissions = env.http.filter(row => row.method === 'POST');
  await save(join(output, 'result.json'), record);
  console.log(JSON.stringify({ output, product: record.productSha, counts: record.counts }));
  if (blocked) process.exitCode = 1;
}

const parent = join(repo, 'tests/e2e/.qa-relay');
await mkdir(parent, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(parent, 'pr-target-change-'));
if (values.output) await mkdir(output);
await run(output);
