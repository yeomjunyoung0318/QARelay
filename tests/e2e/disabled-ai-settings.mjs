// 실제 데모 실행기에서 비활성 AI 설정과 사용자에게 남는 보고서·원본을 확인한다.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { observeApi, sourceDialog } from './ci-handoff-screen.mjs';
import { command, exportProduct, launch, loadJson, LocalProduct, roundMs, stopTree, within } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: { target: { type: 'string' }, output: { type: 'string' },
  case: { type: 'string', multiple: true } } });
assert.equal(process.platform, 'win32', 'Windows 네이티브 환경이 필요합니다.');
assert.match(values.target ?? '', /^[0-9a-f]{40}$/, '--target에 통합 제품의 전체 SHA를 지정하세요.');
const boardPath = '/api/prs/42';
const sourceId = 'ev-checkout-blocked';
const sourcePath = '/api/evidence/' + sourceId;
const cases = [
  { id: 'flag-off', args: ['--without-ai'], env: { QA_AI_ENABLED: '1', QA_AI_TIMEOUT_MS: '250ms' }, live: 'chrome' },
  { id: 'env-off', args: [], env: { QA_AI_ENABLED: '0', QA_AI_PORT: 'unset',
    QA_AI_URL: 'http://127.0.0.1:invalid/v1/summaries' }, live: 'http' },
  { id: 'active-default', args: ['--smoke'], env: {} },
  { id: 'active-bad-timeout', args: ['--smoke'], env: { QA_AI_TIMEOUT_MS: '250ms' }, error: /QA_AI_TIMEOUT_MS/ },
  { id: 'active-bad-port', args: ['--smoke'], env: { QA_AI_PORT: 'unset' }, error: /QA_AI_PORT/ },
  { id: 'off-bad-frontend', args: ['--without-ai', '--smoke'], env: { QA_FRONTEND_PORT: '0' }, error: /포트/ },
  { id: 'off-bad-backend', args: ['--smoke'], env: { QA_AI_ENABLED: '0', QA_BACKEND_PORT: 'unset' },
    error: /argument --backend-port: invalid int value/ },
];
const requested = new Set(values.case ?? cases.map(scenario => scenario.id));
const selected = cases.filter(scenario => requested.has(scenario.id));
assert.equal(requested.size, selected.length, '존재하는 검증 사례를 지정하세요.');

async function directoryNames(folder) {
  try { return await readdir(folder); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function liveChildren(pid) {
  const query = `$rows = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${pid}' | Select-Object ProcessId,Name,CommandLine)
ConvertTo-Json -InputObject $rows -Compress`;
  return JSON.parse(command('pwsh', ['-NoProfile', '-NonInteractive', '-Command', query])).map(row => {
    const cmd = (row.CommandLine ?? '').replaceAll('\\', '/');
    const entry = ['backend/server.py', 'frontend/server.mjs', 'ai-server/server.py'].find(path => cmd.includes(path));
    return { entry: entry ?? row.Name, pid: row.ProcessId };
  }).sort((a, b) => a.entry.localeCompare(b.entry));
}

async function waitForDemo(launcher, expectedLine) {
  for (const end = performance.now() + 22000; performance.now() < end;) {
    if (launcher.output().includes(expectedLine)) return;
    assert.equal(launcher.processHandle.exitCode, null, launcher.output());
    await pause(50);
  }
  throw new Error('데모 준비 시간 초과 ' + launcher.output());
}

const byCheck = rows => rows.toSorted((a, b) => a.checkId.localeCompare(b.checkId));

async function browserReports(browser, stack, output, item) {
  item.browser = await browser.open();
  assert.match(item.browser.browser, /^Chrome\//);
  const page = browser.page;
  const received = await observeApi(page, stack.origin.frontend);
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42' });
  await page.waitFor(() => Boolean(document.querySelector('#view tbody tr')?.getClientRects().length));
  const { value: board } = await received(boardPath);
  await page.click('#handoff-nav');
  const display = await page.waitFor(() => {
    const sections = document.querySelectorAll('#view section');
    if (!sections[1]?.getClientRects().length || !sections[0].querySelector('tbody tr')) return false;
    return { pr: document.querySelector('#pr-number').innerText, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').innerText, reviewedAt: document.querySelector('#reviewed-at').dateTime,
      mode: sections[1].querySelector('h3').innerText,
      sources: [...sections[0].querySelectorAll('a[data-evidence-id]')].map(link => link.dataset.evidenceId).sort() };
  });
  const { value: { report, checks } } = await received(boardPath + '/handoff');
  assert.deepEqual(byCheck(checks), byCheck(board.checks));
  assert.deepEqual(display, { pr: 'PR #42', sha: board.pr.headSha, review: '검토 보류',
    reviewedAt: board.reviewedAt, mode: '요약 미제공', sources: checks.map(check => check.evidenceId).sort() });
  await page.capture(join(output, 'windows-report.png'));
  await page.click('#view a[data-evidence-id="' + sourceId + '"]');
  const dialog = await sourceDialog(page);
  const { value: original } = await received(sourcePath);
  assert.deepEqual([dialog.id, dialog.href, dialog.facts.PR, dialog.facts.SHA, dialog.facts['실제 실행'], dialog.message],
    [original.id, sourcePath, '#42', original.headSha, '실행하지 않음', original.message]);
  await page.capture(join(output, 'windows-original.png'));
  item.screen = { display, dialog };
  return { board, report, original };
}

function verifyResponses({ board, report, original }, expected) {
  assert.deepEqual(board.pr, expected.board.pr);
  assert.deepEqual([board.reviewState, board.reviewedAt], ['on_hold', expected.board.reviewedAt]);
  assert.deepEqual(byCheck(board.checks), byCheck(expected.board.checks));
  const events = rows => new Map(rows.map(event => [event.eventId, event]));
  assert.equal(board.history.length, expected.board.history.length);
  assert.deepEqual(events(board.history), events(expected.board.history));
  assert.deepEqual([report.prNumber, report.headSha, report.reviewState, report.summaryMode, report.summary],
    [42, board.pr.headSha, board.reviewState, 'unavailable', null]);
  assert.deepEqual(report.evidence.map(link => link.id).sort(), board.checks.map(check => check.evidenceId).sort());
  assert.ok(report.evidence.some(link => link.id === sourceId && link.sourceUrl === sourcePath));
  assert.deepEqual(original, expected.original);
}

async function traceEvidence(folder, output, id, enabled) {
  const logs = (await directoryNames(folder)).filter(name => name.endsWith('.jsonl'));
  assert.equal(logs.length, 1, '해당 백엔드의 OTLP 파일 수');
  const stored = id + '-otlp.jsonl';
  await copyFile(join(folder, logs[0]), join(output, stored));
  const lines = (await readFile(join(output, stored), 'utf8')).trimEnd().split('\n');
  const spans = lines.flatMap(line => JSON.parse(line).resourceSpans.flatMap(resource =>
    resource.scopeSpans.flatMap(scope => scope.spans)));
  const builds = spans.filter(span => span.name === 'qa.handoff.build');
  const clients = spans.filter(span => span.name === 'qa.summary.request');
  assert.ok(builds.length >= (enabled ? 1 : 2), '실행기와 사용자 경로의 보고서 요청이 기록되어야 합니다.');
  for (const span of builds) {
    const attrs = Object.fromEntries(span.attributes.map(({ key, value }) => [key, value]));
    assert.deepEqual(attrs['qa.summary.enabled'], { boolValue: enabled });
    assert.deepEqual(attrs['qa.summary.mode'], { stringValue: enabled ? 'demo' : 'unavailable' });
    assert.equal(span.status.code, 1);
  }
  assert.equal(clients.length, enabled ? builds.length : 0);
  assert.equal(spans.filter(span => span.kind === 3).length, clients.length);
  for (const span of clients) {
    assert.equal(span.kind, 3);
    assert.equal(span.status.code, 1);
    assert.ok(builds.some(build => build.traceId === span.traceId && build.spanId === span.parentSpanId));
  }
  return { file: stored, requests: lines.length, reportBuilds: builds.length, summaryClients: clients.length,
    summaryEnabled: enabled, summaryMode: enabled ? 'demo' : 'unavailable' };
}

async function runCase(ctx, scenario, item) {
  const stack = new LocalProduct(ctx, scenario.id);
  const trace = join(stack.dir, 'traces');
  const logsRoot = join(ctx.source, '.qa-relay/demo-logs');
  const oldLogs = await directoryNames(logsRoot);
  let launcher, browser;
  try {
    await stack.prepare();
    item.ports = stack.ports;
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^QA_/i.test(name)));
    Object.assign(env, { PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', QA_DB_PATH: stack.env.QA_DB_PATH,
      QA_EVIDENCE_DIR: stack.evidence, QA_OTLP_DIR: trace, QA_FRONTEND_PORT: String(stack.ports.frontend),
      QA_BACKEND_PORT: String(stack.ports.backend), QA_AI_PORT: String(stack.ports.ai) }, scenario.env);
    launcher = launch(ctx.python, ['ops/run_demo.py', ...scenario.args], { cwd: ctx.source, env });
    item.launcherPid = launcher.processHandle.pid;
    const expectedLine = stack.origin.frontend + '/  PR 42 · on_hold · ' + (scenario.live ? '요약 미제공' : '데모 요약');
    if (scenario.live) {
      await waitForDemo(launcher, expectedLine);
      item.children = liveChildren(item.launcherPid);
      const services = item.children.map(child => child.entry).filter(entry => entry.toLowerCase() !== 'conhost.exe');
      assert.deepEqual(services, ['backend/server.py', 'frontend/server.mjs']);
      let data;
      if (scenario.live === 'chrome') {
        browser = new WindowsBrowser(stack);
        data = await browserReports(browser, stack, ctx.output, item);
      } else {
        data = { board: await stack.board(), report: await stack.handoff(),
          original: await stack.request(sourcePath, 'Evidence') };
      }
      await writeFile(join(ctx.output, scenario.id + '-responses.json'), JSON.stringify(data, null, 2) + '\n');
      verifyResponses(data, ctx.expected);
      item.product = { source: scenario.live, sha: data.board.pr.headSha, review: data.board.reviewState,
        historyRows: data.board.history.length, originals: data.report.evidence.length, verifiedOriginal: data.original.id };
    } else {
      item.exitCode = await within(launcher.closed, 26000, '데모 실행기 종료 시간 초과');
    }
    const logs = (await directoryNames(logsRoot)).filter(name => !oldLogs.includes(name));
    assert.ok(logs.length <= 1);
    item.serviceLogs = logs.length ? (await readdir(join(logsRoot, logs[0]))).sort() : [];
    if (scenario.error) {
      assert.notEqual(item.exitCode, 0);
      assert.ok(!launcher.output().includes('PR 42 ·'), '실패가 예상된 실행기가 보드를 열었습니다.');
      const detail = item.serviceLogs.includes('backend.log') ? await readFile(join(logsRoot, logs[0], 'backend.log'), 'utf8') : '';
      const diagnostic = (launcher.output() + '\n' + detail).split(/\r?\n/).find(line => scenario.error.test(line));
      assert.ok(diagnostic, '설정 오류의 실제 진단을 찾지 못했습니다.');
      item.diagnostic = diagnostic.trim().replaceAll(ctx.scratch, '<임시 폴더>');
      if (scenario.id !== 'active-bad-timeout') assert.deepEqual(item.serviceLogs, []);
    } else {
      const enabled = !scenario.live;
      assert.deepEqual(item.serviceLogs, enabled ? ['ai.log', 'backend.log', 'frontend.log'] : ['backend.log', 'frontend.log']);
      item.launcherBoardLine = launcher.output().split(/\r?\n/).find(line => line === expectedLine);
      assert.ok(item.launcherBoardLine, launcher.output());
      if (enabled) assert.equal(item.exitCode, 0);
      item.trace = await traceEvidence(trace, ctx.output, scenario.id, enabled);
    }
  } finally {
    try { await browser?.close(); }
    finally {
      if (launcher) {
        if (launcher.processHandle.exitCode === null) item.testStoppedLauncher = true;
        await stopTree(launcher);
        item.exitCode = await launcher.closed;
        item.launcherOutput = launcher.output().trim().replaceAll(ctx.scratch, '<임시 폴더>');
      }
      await stack.close();
      item.cleanup = { portsReleased: stack.ports, childPidsExited: [] };
      for (const { pid } of item.children ?? []) {
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
        item.cleanup.childPidsExited.push(pid);
      }
    }
  }
}

const parent = await realpath(tmpdir());
const output = resolve(values.output ?? join(repo, '.qa-relay', 'disabled-ai-' + Date.now()));
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const scratch = await mkdtemp(join(parent, 'qa-relay-disabled-ai-'));
const result = { origin: 'synthetic local', startedAt: new Date().toISOString(), productSha: values.target,
  environment: { windows: release(), node: process.version }, cases: selected.map(scenario => ({
    id: scenario.id, args: scenario.args, settings: scenario.env, status: 'not_run',
  })) };
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target);
  assert.equal(sha, values.target);
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  result.environment.python = command(python, ['--version']);
  const samples = join(source, 'contracts/examples');
  const expected = { board: await loadJson(join(samples, 'board.json')),
    original: await loadJson(join(samples, 'evidence', sourceId + '.json')) };
  for (const [index, scenario] of selected.entries()) {
    const item = result.cases[index];
    const started = performance.now();
    try { await runCase({ source, scratch, python, expected, output, http: [] }, scenario, item); item.status = 'passed'; }
    catch (error) { item.status = 'failed'; item.error = String(error.message).replaceAll(scratch, '<임시 폴더>'); }
    item.elapsedMs = roundMs(performance.now() - started);
    console.log(item.id, item.status, item.error ?? '');
  }
} finally {
  try {
    const actual = await realpath(scratch);
    assert.equal(dirname(actual).toLowerCase(), parent.toLowerCase());
    assert.match(basename(actual), /^qa-relay-disabled-ai-[a-z\d]+$/i);
    await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 300 });
    result.scratchRemoved = true;
  } finally {
    result.finishedAt = new Date().toISOString();
    result.counts = Object.fromEntries(['passed', 'failed', 'skipped', 'not_run'].map(status =>
      [status, result.cases.filter(item => item.status === status).length]));
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(result.counts, output);
    if (result.counts.failed || result.counts.not_run || !result.scratchRemoved) process.exitCode = 1;
  }
}
