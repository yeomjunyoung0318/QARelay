import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, loadJson, LocalProduct, roundMs } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';
import { checksScreen, observeApi, reportScreen, sourceDialog, visibleOriginal } from './ci-handoff-screen.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: { target: { type: 'string' }, output: { type: 'string' } } });
const provenance = '로컬 합성 (synthetic local)';
const prTitle = '계약 검사 인수인계 · ' + provenance;
const boardPath = '/api/prs/44';
const digest = data => createHash('sha256').update(data).digest('hex');
const displayUtc = iso => iso.replace('T', ' ').replace(/Z$/, ' UTC');
const save = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + '\n', 'utf8');

async function runJourney(output) {
  const started = performance.now();
  const record = { provenance, startedAt: new Date().toISOString(), samples: 1, steps: [], milestones: {} };
  function mark(name) {
    record.milestones[name] = roundMs(performance.now() - started);
  }
  const run = {};
  let temp, stack, browser, page, api, trusted, neighbor, artifact, event, source, receiptArgs, blockedBy;
  let registered = false;
  async function step(group, id, action) {
    if (blockedBy && group !== 'cleanup') {
      record.steps.push({ group, id, status: 'not_run', blockedBy });
      return;
    }
    const begin = performance.now();
    try {
      const observed = await action();
      record.steps.push({ group, id, status: 'passed', ms: roundMs(performance.now() - begin), observed });
    } catch (error) {
      const message = String(error.message).replaceAll(run.scratch ?? '<scratch>', '<임시 폴더>')
        .replaceAll(output, '<결과 폴더>').replaceAll(repo, '<저장소>');
      record.steps.push({ group, id, status: 'failed', ms: roundMs(performance.now() - begin), error: message });
      blockedBy ??= id;
      console.error(provenance, id, message);
    }
  }
  function python(args, timeout) {
    const result = spawnSync('py', ['-3', ...args], { cwd: run.source, env: stack.env,
      windowsHide: true, encoding: 'utf8', timeout });
    if (result.error) throw result.error;
    return result;
  }
  async function submit(name, expected) {
    const result = python(receiptArgs, 30000);
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    await writeFile(join(output, 'receipts', name + '.json'), result.stdout, 'utf8');
    assert.equal(value.evidenceId, source.id);
    assert.equal(value.eventId, event.eventId);
    assert.equal(value.source, expected === 'accepted' ? 'installed' : 'reused');
    assert.equal(value.publication, expected);
    assert.deepEqual(value.receipt, { schemaVersion: 1, eventId: event.eventId, result: expected });
    return value;
  }
  await step('preparation', 'start', async () => {
    assert.equal(process.platform, 'win32');
    if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);
    run.sha = command('git', ['rev-parse', '--verify', (values.target ?? 'HEAD') + '^{commit}'], repo);
    record.productCommit = run.sha;
    trusted = { number: 44, title: prTitle, headSha: run.sha, requiredChecks: ['contracts'] };
    record.trustedPr = trusted;
    mark('targetPinned');
    temp = await realpath(join(process.env.SystemRoot, 'Temp'));
    run.scratch = await mkdtemp(join(temp, 'qa-relay-ci-handoff-'));
    run.source = join(run.scratch, 'product');
    // 수집기는 자신의 Git HEAD를 검사한다. 이전 제품 SHA도 사용자 브랜치를 이동하지 않고 재현한다.
    command('git', ['worktree', 'add', '--quiet', '--detach', run.source, trusted.headSha], repo);
    registered = true;
    assert.equal(command('git', ['rev-parse', 'HEAD'], run.source), trusted.headSha);
    run.python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
    stack = new LocalProduct(run, 'pr44');
    await stack.prepare();
    assert.ok(!Object.values(stack.ports).includes(4173));
    const configs = join(stack.dir, 'boards');
    await mkdir(configs);
    await save(join(configs, 'pr-44.json'), { schemaVersion: 1, pr: trusted, initialEvents: [], rerunEvents: [] });
    Object.assign(stack.env, { QA_ADDITIONAL_DEMOS_DIR: configs, QA_AI_ENABLED: '1', QA_OTLP_DIR: '',
      GITHUB_ACTIONS: 'false', TEMP: run.scratch, TMP: run.scratch });
    await mkdir(join(output, 'receipts'));
    const pids = {};
    for (const service of ['ai', 'backend', 'frontend']) pids[service] = await stack.start(service);
    browser = new WindowsBrowser(stack);
    const chrome = await browser.open();
    assert.match(chrome.browser, /^(Headless)?Chrome\//);
    record.environment = { windows: release(), node: process.version,
      python: command(run.python, ['--version']), pwsh: command('pwsh', ['-NoProfile', '-Command',
        '$PSVersionTable.PSVersion.ToString()']), ...chrome, ports: stack.ports, pids };
    page = browser.page;
    api = await observeApi(page, stack.origin.frontend);
    mark('servicesAndBrowserReady');
  });
  await step('product', 'initial-board', async () => {
    await page.send('Page.navigate', { url: stack.origin.frontend + '/' });
    await page.waitFor(() => document.querySelector('#pr-number')?.innerText === 'PR #42' && document.querySelector('tbody tr'));
    neighbor = (await api('/api/prs/42')).value;
    assert.equal(neighbor.history.length, 8);
    await page.click('#pr-links a[href="/?pr=44"]');
    const screen = await checksScreen(page, '검토 보류');
    mark('initialHoldVisible');
    assert.deepEqual(screen.queue, ['PR #42', 'PR #44']);
    assert.ok(screen.selected.includes('PR #44') && screen.selected.includes(provenance));
    assert.deepEqual([screen.title, screen.sha, screen.rows, screen.check, screen.requirement, screen.result,
      screen.attempt, screen.source], [prTitle, trusted.headSha, 1, 'contracts', '필수', '미실행', '시도 없음', '원본 없음']);
    const board = (await api(boardPath)).value;
    assert.deepEqual(board.pr, trusted);
    assert.deepEqual(board.history, []);
    assert.equal(board.reviewState, 'on_hold');
    assert.deepEqual([board.checks[0].status, board.checks[0].reason, board.checks[0].evidenceId],
      ['not_run', 'missing_event', null]);
    await page.capture(join(output, 'windows-pr44-initial.png'));
    return { screen, reviewState: board.reviewState, history: 0, neighborHistory: neighbor.history.length };
  });
  await step('product', 'collect', async () => {
    const root = join(output, 'bundles');
    mark('collectorStarted');
    const result = python(['ops/ci/collect_contract_evidence.py', '--pr-number', '44', '--attempt', '1',
      '--output-root', root], 150000);
    mark('collectorReturned');
    const produced = JSON.parse(result.stdout);
    assert.match(produced.runId, /^[a-f0-9]{32}$/);
    artifact = join(root, produced.runId);
    assert.equal(await realpath(produced.artifact), await realpath(artifact));
    const runInfo = await loadJson(join(artifact, 'run.json'));
    record.collector = { bundle: relative(output, artifact).replaceAll('\\', '/'), exitCode: result.status, ...runInfo };
    assert.equal(result.status, 0, JSON.stringify(runInfo));
    assert.deepEqual([runInfo.origin, runInfo.headSha, runInfo.platform, runInfo.status], ['local', trusted.headSha, 'Windows', 'passed']);
    assert.ok(Number.isSafeInteger(runInfo.counts.passed) && runInfo.counts.passed > 0);
    assert.deepEqual([runInfo.counts.failed, runInfo.counts.skipped], [0, 0]);
    event = await loadJson(join(artifact, 'event.json'));
    assert.equal(event.eventId, 'event-' + produced.runId);
    assert.equal(event.evidenceId, 'ev-' + produced.runId);
    assert.deepEqual([event.prNumber, event.headSha, event.checkId, event.status, event.attempt, event.sequence],
      [trusted.number, trusted.headSha, 'contracts', 'passed', 1, 1]);
    assert.deepEqual([runInfo.eventId, runInfo.evidenceId], [event.eventId, event.evidenceId]);
    const filename = event.evidenceId + '.json';
    assert.deepEqual((await readdir(artifact)).sort(), ['event.json', 'evidence', 'run.json']);
    assert.deepEqual(await readdir(join(artifact, 'evidence')), [filename]);
    source = await loadJson(join(artifact, 'evidence', filename));
    for (const key of ['prNumber', 'headSha', 'checkId', 'status', 'attempt', 'sequence', 'observedAt']) {
      assert.equal(source[key], event[key]);
    }
    assert.deepEqual([source.id, source.kind, source.executed], [event.evidenceId, 'check_result', true]);
    assert.equal(source.message, '개별 계약 검사 ' + runInfo.counts.passed + '개를 실행해 통과했다.');
    receiptArgs = ['ops/ci/import_ci_bundle.py', '--bundle', artifact, '--evidence-dir', stack.evidence,
      '--port', String(stack.ports.backend)];
    const hashes = {};
    for (const name of ['run.json', 'event.json', 'evidence/' + filename]) hashes[name] = digest(await readFile(join(artifact, name)));
    return { observedAt: event.observedAt, sha256: hashes };
  });
  await step('product', 'import', async () => {
    mark('importStarted');
    const result = await submit('first', 'accepted');
    mark('receiptAccepted');
    const installed = await readFile(join(stack.evidence, source.id + '.json'));
    assert.deepEqual(installed, await readFile(join(artifact, 'evidence', source.id + '.json')));
    return { publication: result.publication, installedSha256: digest(installed) };
  });
  await step('product', 'refresh', async () => {
    mark('refreshStarted');
    await page.send('Page.reload', { ignoreCache: true });
    const screen = await checksScreen(page, '검토 가능');
    mark('reviewableVisible');
    assert.deepEqual([screen.sha, screen.review, screen.rows, screen.check, screen.requirement, screen.result,
      screen.attempt, screen.source, screen.observedAt, screen.navigation],
    [trusted.headSha, '검토 가능', 1, 'contracts', '필수', '통과', '1차', source.id, event.observedAt, 'reload']);
    const board = (await api(boardPath)).value;
    assert.deepEqual(board.pr, trusted);
    assert.deepEqual(board.history, [event]);
    assert.equal(board.reviewState, 'reviewable');
    return { screen, history: board.history.length };
  });
  await step('product', 'report', async () => {
    mark('reportClick');
    await page.click('#handoff-nav');
    const screen = await reportScreen(page);
    mark('reportCitationVisible');
    const { value: body, headers } = await api(boardPath + '/handoff');
    const value = body.report ?? body;
    if (body.report) {
      assert.deepEqual(body.checks, [{ checkId: 'contracts', required: true, status: 'passed', reason: 'observed',
        attempt: event.attempt, evidenceId: source.id, sourceUrl: '/api/evidence/' + source.id }]);
    }
    assert.deepEqual([value.prNumber, value.headSha, value.reviewState, value.scope, value.unverified,
      value.summaryMode, value.summary.evidenceIds], [44, trusted.headSha, 'reviewable', ['contracts'], [], 'demo', [source.id]]);
    const href = '/api/evidence/' + source.id;
    assert.deepEqual(value.evidence, [{ id: source.id, sourceUrl: href }]);
    const timeHeader = Object.entries(headers).find(([key]) => key.toLowerCase() === 'qa-reviewed-at')?.[1];
    assert.equal(timeHeader, event.observedAt);
    assert.deepEqual(screen.citations, [{ id: source.id, text: source.id, href }]);
    assert.deepEqual(screen.sources, screen.citations);
    assert.deepEqual([screen.reviewedAt, screen.facts['판정 기준 시각'], screen.facts['대상 PR'], screen.facts['결과 기준 SHA'],
      screen.facts['검토 상태'], screen.facts['검사 범위']], [event.observedAt, displayUtc(event.observedAt), '#44',
      trusted.headSha, '검토 가능', 'contracts']);
    return { screen, response: body, reviewedAtHeader: timeHeader };
  });
  await step('product', 'citation', async () => {
    mark('citationClick');
    await page.click('#view .row > div:last-child h4:last-of-type + ul a');
    const screen = await sourceDialog(page);
    mark('sourceDetailVisible');
    const facts = screen.facts;
    assert.deepEqual([screen.id, facts['검사'], facts.PR, facts.SHA, facts['실제 실행'], facts['원본 종류'], facts['관찰 결과'],
      facts['관찰 시각'], screen.message, screen.action, screen.href], [source.id, 'contracts', '#44', trusted.headSha,
      '실행함', '개별 검사', '통과', displayUtc(event.observedAt), source.message, '원본 JSON 열기', '/api/evidence/' + source.id]);
    assert.deepEqual((await api(screen.href)).value, source);
    await page.capture(join(output, 'windows-pr44-source.png'));
    return screen;
  });
  await step('product', 'raw-json', async () => {
    const path = '/api/evidence/' + source.id;
    mark('rawLinkClick');
    await page.click('#evidence-body a');
    const raw = await visibleOriginal(page, path);
    mark('rawJsonVisible');
    assert.deepEqual(raw.value, source);
    assert.deepEqual((await api(path, 'Document')).value, source);
    return raw;
  });
  await step('product', 'replay-and-neighbor', async () => {
    const replay = await submit('replay', 'duplicate');
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=44&view=history' });
    await page.waitFor(() => document.querySelector('#view details summary')?.getClientRects().length);
    if (!await page.evaluate(() => document.querySelector('#view details').open)) await page.click('#view details summary');
    const visible = await page.waitFor(id => {
      const view = document.querySelector('#view');
      return view?.innerText.includes('수신 이벤트 1건') && view.innerText.includes(id) && view.innerText;
    }, event.eventId);
    assert.deepEqual((await api(boardPath)).value.history, [event]);
    await page.click('#pr-links a[href="/?pr=42"], #pr-links a[href^="/?pr=42&"]');
    await page.waitFor(() => document.querySelector('#pr-number')?.innerText === 'PR #42' && document.querySelector('#view-title'));
    if (!await page.evaluate(() => document.querySelector('#history-nav').matches('[aria-current="page"]'))) {
      await page.click('#history-nav');
    }
    await page.waitFor(() => document.querySelector('#view')?.innerText.includes('수신 이벤트 8건'));
    const after = (await api('/api/prs/42')).value;
    assert.deepEqual(after.history, neighbor.history);
    assert.deepEqual(after.checks, neighbor.checks);
    assert.equal(after.reviewState, neighbor.reviewState);
    return { publication: replay.publication, pr44History: visible, pr42Before: neighbor.history.map(e => e.eventId),
      pr42After: after.history.map(e => e.eventId), pr42Review: after.reviewState };
  });
  await step('cleanup', 'shutdown', async () => {
    const errors = [];
    const chrome = browser?.child;
    try { await browser?.close(); } catch (error) {
      if (error.message !== '브라우저 연결 종료' || !chrome || await chrome.closed !== 0) errors.push(error);
    }
    try { await stack?.close(); } catch (error) { errors.push(error); }
    try {
      if (registered) command('git', ['worktree', 'remove', run.source], repo);
      if (run.scratch && !errors.length) {
        const actual = await realpath(run.scratch);
        assert.equal(dirname(actual).toLowerCase(), temp.toLowerCase());
        assert.match(basename(actual), /^qa-relay-ci-handoff-[a-z0-9]+$/i);
        await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 200 });
      }
    } catch (error) { errors.push(error); }
    if (errors.length) throw new Error(errors.map(error => error.message).join(' / '));
    return { chromeExit: chrome ? await chrome.closed : null, releasedPorts: stack?.ports };
  });
  record.counts = {};
  for (const group of ['preparation', 'product', 'cleanup']) {
    record.counts[group] = Object.fromEntries(['passed', 'failed', 'skipped', 'not_run'].map(status =>
      [status, record.steps.filter(item => item.group === group && item.status === status).length]));
  }
  record.finishedAt = new Date().toISOString();
  await save(join(output, 'result.json'), record);
  console.log(provenance, output, record.counts);
  if (blockedBy) process.exitCode = 1;
}

const localResults = join(repo, 'tests/e2e/.qa-relay');
await mkdir(localResults, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(localResults, 'ci-handoff-'));
if (values.output) await mkdir(output);
await runJourney(output);
