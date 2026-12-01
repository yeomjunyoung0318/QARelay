import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sourceDialog, visibleOriginal } from './ci-handoff-screen.mjs';
import { command, exportProduct, loadJson, LocalProduct } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, bundle: { type: 'string' }, 'pr-sha': { type: 'string' }, line: { type: 'string' },
  'legacy-bundle': { type: 'boolean', default: false }, 'absent-suite': { type: 'boolean', default: false },
  'required-pwsh': { type: 'string' }, 'observed-pwsh': { type: 'string' },
} });
assert.equal(process.platform, 'win32');
assert.match(values.target ?? '', /^[a-f0-9]{7,40}$/, '검증할 제품 커밋이 필요합니다.');
assert.match(values['pr-sha'] ?? '', /^[a-f0-9]{40}$/, '합성 PR에 미리 지정한 검사 대상 커밋이 필요합니다.');
const absent = values['absent-suite'];
const legacy = values['legacy-bundle'];
const requiredPowerShell = values['required-pwsh'];
const observedPowerShell = values['observed-pwsh'];
assert.ok([absent, legacy, requiredPowerShell !== undefined].filter(Boolean).length <= 1, '묶음에 맞는 검증 조건 하나를 지정하세요.');
assert.equal(requiredPowerShell !== undefined, observedPowerShell !== undefined, '검사 당시의 요구 버전과 실행 환경 버전을 함께 지정하세요.');
function expectedObservation() {
  if (requiredPowerShell !== undefined) {
    for (const version of [requiredPowerShell, observedPowerShell]) assert.match(version, /^\d+(?:\.\d+){1,3}$/);
    return { number: 53, status: 'environment_blocked', label: '환경 차단', executed: false };
  }
  if (absent) return { number: 51, status: 'not_run', label: '미실행', executed: false };
  return { number: 47, status: 'failed', label: '실패', executed: true };
}
const { number, status, label, executed } = expectedObservation();
if (executed && !legacy) assert.match(values.line ?? '', /^[1-9]\d*$/, '합성 검사 커밋에서 확인한 첫 실패 행 번호가 필요합니다.');
assert.ok(values.bundle, '로컬 수집기 묶음이 필요합니다.');
const boardPath = '/api/prs/' + number;
const bundle = await realpath(values.bundle);
const repo = resolve('.');
const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'qa-relay-ci-failure-source-'));
const parent = join(repo, '.qa-relay', 'measurements');
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, 'ci-failure-source-'));
const result = { startedAt: new Date().toISOString(), windows: release(),
  trustedPr: { number, title: `합성 계약 ${label}의 인수인계`,
    headSha: values['pr-sha'], requiredChecks: ['contracts'] },
  legacyBundle: legacy, expectedStatus: status, expectedLine: executed && !legacy ? Number(values.line) : null };
let stack, browser;
try {
  const { sha, source } = await exportProduct(repo, scratch, values.target, ['ops/ci']);
  result.productSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ scratch, source, python, http: [] }, 'pr' + number);
  await stack.prepare();
  const configs = join(stack.dir, 'prs');
  await mkdir(configs);
  await writeFile(join(configs, 'pr' + number + '.json'), JSON.stringify({
    schemaVersion: 1, pr: result.trustedPr, initialEvents: [], rerunEvents: [],
  }));
  Object.assign(stack.env, { QA_AI_ENABLED: '0', QA_ADDITIONAL_DEMOS_DIR: configs });
  await stack.start('backend');
  await stack.start('frontend');
  const before = await stack.request(boardPath, 'Board');
  assert.deepEqual([before.reviewState, before.checks[0].status, before.checks[0].reason, before.history.length],
    ['on_hold', 'not_run', 'missing_event', 0]);
  const run = await loadJson(join(bundle, 'run.json'));
  assert.deepEqual([run.origin, run.headSha, run.status], ['local', result.trustedPr.headSha, status]);
  if (executed) assert.equal(run.counts.failed, 1);
  else assert.equal(run.counts, null);
  const submit = () => JSON.parse(command(python, ['-X', 'utf8', 'ops/ci/import_ci_bundle.py', '--bundle', bundle,
    '--evidence-dir', stack.evidence, '--port', String(stack.ports.backend)], source));
  const receipt = submit();
  result.receipt = receipt;
  assert.deepEqual([receipt.publication, receipt.source, receipt.evidenceId], ['accepted', 'installed', run.evidenceId]);
  const jsonFile = run.evidenceId + '.json';
  assert.deepEqual(await readFile(join(stack.evidence, jsonFile)), await readFile(join(bundle, 'evidence', jsonFile)));
  const expected = await loadJson(join(bundle, 'evidence', jsonFile));
  if (!executed) {
    result.replay = submit();
    assert.deepEqual([result.replay.publication, result.replay.source, result.replay.eventId],
      ['duplicate', 'reused', receipt.eventId]);
  }
  const board = await stack.request(boardPath, 'Board');
  assert.deepEqual([board.reviewState, board.checks[0].status, board.checks[0].reason, board.history.length],
    ['on_hold', status, 'observed', 1]);
  assert.deepEqual(board.history, [await loadJson(join(bundle, 'event.json'))]);
  result.history = board.history.length;
  result.check = board.checks[0];
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  const page = browser.page;
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + number + '&view=handoff' });
  result.row = await page.waitFor(id => {
    const view = document.querySelector('#view');
    const row = view?.querySelector('tr a[data-evidence-id="' + id + '"]')?.closest('tr');
    if (!view?.innerText.includes('요약 미제공') || !row) return false;
    return row.innerText;
  }, run.evidenceId);
  assert.ok(['contracts', '필수', label].every(value => result.row.includes(value)));
  await page.click('#view tr a[data-evidence-id="' + run.evidenceId + '"]');
  const detail = await sourceDialog(page);
  assert.deepEqual([detail.id, detail.facts.PR, detail.facts.SHA, detail.facts['실제 실행'], detail.message],
    [run.evidenceId, '#' + number, result.trustedPr.headSha, executed ? '실행함' : '실행하지 않음', expected.message]);
  assert.equal(expected.executed, executed);
  const where = detail.message.match(/contracts\/Test-Contracts\.ps1\s*(?:[:(·,]\s*|\s+)(\d+)/);
  if (requiredPowerShell) {
    result.requiredPowerShell = requiredPowerShell;
    result.observedPowerShell = observedPowerShell;
    assert.ok(detail.message.includes(requiredPowerShell) && detail.message.includes(observedPowerShell));
    assert.equal(detail.facts['관찰 결과'], label);
  } else if (absent) assert.match(detail.message, /진입점/);
  else if (result.legacyBundle) assert.doesNotMatch(detail.message, /contracts\/Test-Contracts\.ps1/);
  else assert.equal(Number(where?.[1]), result.expectedLine, detail.message);
  result.originalMessage = detail.message;
  await page.capture(join(output, 'windows-pr' + number + '-source.png'));
  await page.click('#evidence-body a');
  const raw = await visibleOriginal(page, detail.href);
  assert.deepEqual(raw.value, expected);
  result.rawPath = raw.path;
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
    console.log(JSON.stringify({ output, verified: Boolean(result.verified) }));
    const dir = await realpath(scratch);
    assert.equal(dirname(dir).toLowerCase(), temp.toLowerCase());
    assert.ok(basename(dir).startsWith('qa-relay-ci-failure-source-'));
    await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
