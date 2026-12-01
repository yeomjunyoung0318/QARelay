import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { observeApi, reportScreen, sourceDialog } from './ci-handoff-screen.mjs';
import { command, exportProduct, loadJson, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  target: { type: 'string' }, 'contract-target': { type: 'string' }, output: { type: 'string' },
} });
assert.equal(process.platform, 'win32');
for (const sha of [values.target, values['contract-target']]) assert.match(sha ?? '', /^[a-f0-9]{7,40}$/);
const testedSha = command('git', ['rev-parse', '--verify', values['contract-target'] + '^{commit}'], repo);
const temp = await realpath(tmpdir());
const measurements = join(repo, '.qa-relay/measurements');
await mkdir(measurements, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(measurements, 'ci-attempt-'));
if (values.output) await mkdir(output);
const scratch = await mkdtemp(join(temp, 'qa-relay-ci-attempt-'));
const result = { startedAt: new Date().toISOString(), windows: release(), testedSha, prNumber: 52, runs: [], replays: [] };
const boardPath = '/api/prs/52';
let stack, browser;

try {
  const product = await exportProduct(repo, scratch, values.target, ['ops/ci']);
  result.productSha = product.sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  const fixture = join(scratch, 'input');
  // 검사할 SHA는 고정하고, 그 입력을 처리하는 수집기만 통합 제품의 버전으로 교체한다.
  command('git', ['clone', '--quiet', '--shared', '--no-checkout', '--', repo, fixture], scratch);
  command('git', ['update-ref', '--no-deref', 'HEAD', testedSha], fixture);
  assert.equal(command('git', ['rev-parse', 'HEAD'], fixture), testedSha);
  await cp(join(product.source, 'ops/ci'), join(fixture, 'ops/ci'), { recursive: true });
  stack = new LocalProduct({ scratch, source: product.source, python, http: [] }, 'pr52');
  await stack.prepare();
  const configs = join(scratch, 'boards');
  await mkdir(configs);
  await writeFile(join(configs, 'pr52.json'), JSON.stringify({ schemaVersion: 1,
    pr: { number: 52, title: '로컬 계약 검사 재실행', headSha: testedSha, requiredChecks: ['contracts'] },
    initialEvents: [], rerunEvents: [] }));
  Object.assign(stack.env, { QA_ADDITIONAL_DEMOS_DIR: configs, QA_AI_ENABLED: '1', GITHUB_ACTIONS: 'false' });
  for (const service of ['ai', 'backend', 'frontend']) await stack.start(service);
  const runPython = (cwd, args) => JSON.parse(execFileSync(python, args, {
    cwd, env: stack.env, windowsHide: true, encoding: 'utf8', timeout: 150000,
  }));
  const publish = bundle => runPython(product.source, ['ops/ci/import_ci_bundle.py', '--bundle', bundle,
    '--evidence-dir', stack.evidence, '--port', String(stack.ports.backend)]);
  const initial = await stack.request(boardPath, 'Board');
  assert.deepEqual([initial.pr.headSha, initial.reviewState, initial.history.length], [testedSha, 'on_hold', 0]);
  const bundles = [];
  const events = [];
  for (const attempt of [1, 2]) {
    const run = runPython(fixture, ['ops/ci/collect_contract_evidence.py', '--pr-number', '52', '--output-root', join(scratch, 'bundles')]);
    const { artifact, ...record } = run;
    const event = await loadJson(join(artifact, 'event.json'));
    assert.deepEqual([run.origin, event.prNumber, event.headSha, event.checkId, event.attempt, event.sequence],
      ['local', 52, testedSha, 'contracts', attempt, 1]);
    assert.equal(run.status, 'passed');
    assert.ok(run.counts.passed > 0 && run.counts.failed === 0 && run.counts.skipped === 0);
    const receipt = publish(artifact);
    assert.deepEqual(receipt.receipt, { schemaVersion: 1, eventId: event.eventId, result: 'accepted' });
    const raw = await readFile(join(artifact, 'evidence', event.evidenceId + '.json'));
    assert.deepEqual(raw, await readFile(join(stack.evidence, event.evidenceId + '.json')));
    events.push(event);
    bundles.push(artifact);
    const board = await stack.request(boardPath, 'Board');
    assert.deepEqual(board.history, events);
    assert.deepEqual([board.reviewState, board.checks[0].evidenceId], ['reviewable', event.evidenceId]);
    result.runs.push({ attempt, record, receipt, sourceSha256: createHash('sha256').update(raw).digest('hex') });
  }
  for (const [index, bundle] of bundles.entries()) {
    const replay = publish(bundle);
    assert.deepEqual(replay.receipt, { schemaVersion: 1, eventId: events[index].eventId, result: 'duplicate' });
    assert.equal(replay.source, 'reused');
    result.replays.push(replay.receipt);
  }
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  const api = await observeApi(page, stack.origin.frontend);
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=52&view=history' });
  const history = await page.waitFor(() => {
    const rows = [...document.querySelectorAll('#view details li')];
    return rows.length === 2 && rows.map(row => row.querySelector('a').dataset.evidenceId);
  });
  assert.deepEqual(history, [events[1].evidenceId, events[0].evidenceId]);
  assert.deepEqual((await api(boardPath)).value.history, events);
  await page.capture(join(output, 'windows-pr52-history.png'));
  result.visibleOriginals = [];
  for (const event of events) {
    await page.click('#view a[data-evidence-id="' + event.evidenceId + '"]');
    const source = await sourceDialog(page);
    const { value } = await api(source.href);
    assert.deepEqual([source.id, source.facts.PR, source.facts.SHA, source.facts['시도 · 순번'], value.attempt, value.executed],
      [event.evidenceId, '#52', testedSha, event.attempt + '차 · 순번 1', event.attempt, true]);
    result.visibleOriginals.push({ id: source.id, sha: value.headSha, attempt: value.attempt });
    await page.key('Escape');
    await page.waitFor(() => !document.querySelector('dialog[open]'));
  }
  await page.click('#handoff-nav');
  const report = await reportScreen(page);
  result.currentCitation = report.citations.map(source => source.id);
  assert.deepEqual(result.currentCitation, [events[1].evidenceId]);
  assert.deepEqual([report.facts['결과 기준 SHA'], report.reviewedAt], [testedSha, events[1].observedAt]);
  result.verified = true;
} catch (error) {
  result.error = error.message;
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    await stack?.close();
    const actual = await realpath(scratch);
    assert.equal(dirname(actual).toLowerCase(), temp.toLowerCase());
    assert.match(basename(actual), /^qa-relay-ci-attempt-[a-z0-9]+$/i);
    await rm(actual, { recursive: true, maxRetries: 5, retryDelay: 200 });
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, verified: Boolean(result.verified) }));
  }
}
