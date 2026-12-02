import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { firstBrowserResponses, firstViewContracts } from './browser-response-contracts.mjs';
import { command, loadJson } from './local-product.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, trace: { type: 'string' }, output: { type: 'string' },
} });
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/, '--target 로컬 제품 커밋');
const repo = fileURLToPath(new URL('../../', import.meta.url));
const target = command('git', ['rev-parse', '--verify', values.target + '^{commit}'], repo);
const fromTarget = path => command('git', ['show', target + ':' + path], repo);
const schema = JSON.parse(fromTarget('contracts/v1.schema.json'));
const contracts = firstViewContracts(schema, 42);
const controls = {
  CheckOverview: ['check-overview.json', 'historyEventIds'], HandoffWithChecks: ['handoff-with-checks.json', 'checks'],
  Board: ['board.json', 'history'], Handoff: ['handoff.json', 'scope'],
};

async function readResponses() {
  if (!values.trace) return Object.values(contracts).map(contract => ({
    method: 'GET', ...contract, body: JSON.parse(fromTarget('contracts/examples/' + controls[contract.shape][0])),
  }));
  const result = await loadJson(join(dirname(values.trace), 'result.json'));
  assert.equal(result.targetCommit, target);
  const trace = (await readFile(values.trace, 'utf8')).trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
  return firstBrowserResponses(trace, contracts);
}

async function validate(dir, rows, expectedFailures) {
  const trace = join(dir, 'controls.jsonl');
  await writeFile(trace, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const run = spawnSync('pwsh', ['-NoProfile', '-File', join(repo, 'tests/e2e/Test-LiveContracts.ps1'),
    '-Trace', trace, '-Schema', join(dir, 'schema.json')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (run.error) throw run.error;
  assert.equal(run.status, expectedFailures.length ? 1 : 0, run.stderr || run.stdout);
  const result = JSON.parse(run.stdout);
  assert.deepEqual(result, { checked: rows.length, shapes: { [contracts.checks.shape]: 1, [contracts.report.shape]: 1 },
    failures: expectedFailures });
  return { exitCode: run.status, ...result };
}

const originals = await readResponses();
const altered = structuredClone(originals);
const pairs = altered.map(({ shape, path, requestId, body }) => {
  const removedRequired = controls[shape][1];
  assert.ok(schema.$defs[shape].required.includes(removedRequired) && Object.hasOwn(body, removedRequired));
  delete body[removedRequired];
  return { shape, path, requestId, removedRequired };
});
const failures = altered.map(({ method, path, shape }, i) => [i + 1, method, path, shape].join(' '));
const dir = await mkdtemp(join(tmpdir(), 'qa-relay-browser-contracts-'));
try {
  await writeFile(join(dir, 'schema.json'), JSON.stringify(schema));
  const valid = await validate(dir, originals, []);
  const missingRequired = await validate(dir, altered, failures);
  const report = { targetCommit: target, source: values.trace ? 'chrome-http-trace' : 'contract-examples',
    pairs, valid, missingRequired };
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values.output) await writeFile(values.output, json, { flag: 'wx' });
  process.stdout.write(json);
} finally {
  await rm(join(dir, 'controls.jsonl'), { force: true });
  await rm(join(dir, 'schema.json'), { force: true });
  await rmdir(dir);
}
