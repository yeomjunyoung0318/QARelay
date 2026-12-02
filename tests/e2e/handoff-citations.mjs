import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { observeBrowserRequests } from './board-transfer-observer.mjs';
import { command, exportProduct, loadJson, LocalProduct } from './local-product.mjs';
import { readCompletedDownload } from './saved-handoff.mjs';
import { inspectReviewStatement } from './summary-review-statement.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

const { values } = parseArgs({ options: {
  target: { type: 'string' }, 'backend-target': { type: 'string' }, baseline: { type: 'boolean' },
  output: { type: 'string' }, 'review-statement': { type: 'string' }, 'check-citation': { type: 'string' },
  'check-result': { type: 'string' }, 'report-target': { type: 'string' }, 'invalid-target-date': { type: 'boolean' },
  'scope-statement': { type: 'string' },
} });
assert.equal(process.platform, 'win32');
for (const option of ['target', 'backend-target']) if (values[option]) assert.match(values[option], /^[0-9a-f]{7,40}$/);
const reviewStatement = values['review-statement'];
const checkCitation = values['check-citation'];
const checkResult = values['check-result'];
const reportTarget = values['report-target'];
const invalidTargetDate = values['invalid-target-date'];
if (invalidTargetDate) assert.ok(reportTarget, '달력 대조는 보고서 대상 줄 검증에서 실행한다.');
const scopeStatement = values['scope-statement'];
if (scopeStatement !== undefined) assert.ok(['role', 'counts'].includes(scopeStatement));
const checkPhase = checkCitation ?? checkResult ?? (scopeStatement && (values.baseline ? 'before' : 'after'));
const linePhase = checkPhase ?? reviewStatement ?? reportTarget;
if (linePhase !== undefined) assert.ok(['before', 'after'].includes(linePhase) && (!values.baseline || scopeStatement));
assert.ok([checkCitation, checkResult, reviewStatement, reportTarget, scopeStatement].filter(value => value !== undefined).length <= 1);
const repo = resolve('.');
const oldId = 'ev-previous-checkout';
const cited = '[' + oldId + ']';

async function readWindow(page, origin) {
  await page.send('Page.navigate', { url: origin + '/?pr=42&view=handoff' });
  await page.waitFor(() => document.querySelector('#view section dl') && document.querySelector('#view tbody'));
  return page.evaluate(marker => {
    const [basis, summary] = document.querySelectorAll('#view section');
    return { mode: summary.querySelector('h3').innerText, displaysPriorCitation: summary.innerText.includes(marker),
      review: document.querySelector('#review-state').innerText, sha: document.querySelector('#head-sha').textContent,
      reviewedAt: document.querySelector('#reviewed-at').dateTime,
      checks: basis.querySelectorAll('tbody tr').length,
      sources: [...basis.querySelectorAll('a[data-evidence-id]')].map(a => a.dataset.evidenceId).sort() };
  }, cited);
}

async function serveSummary(port, value, requests) {
  const replacement = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    requests.push({ path: request.url, prNumber: input.prNumber, sha: input.headSha, reviewedAt: input.reviewedAt,
      allowedIds: input.checks.map(check => check.evidenceId).filter(Boolean).sort() });
    if (scopeStatement) requests.at(-1).requiredChecks = input.checks.filter(check => check.required).map(check => check.checkId).sort();
    const body = Buffer.from(JSON.stringify(value));
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length }).end(body);
  });
  replacement.listen(port, '127.0.0.1');
  await once(replacement, 'listening');
  return replacement;
}

async function closeSummary(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

const temp = await realpath(tmpdir());
const measurements = join(repo, '.qa-relay/measurements');
await mkdir(values.output ? dirname(resolve(values.output)) : measurements, { recursive: true });
const output = values.output ? resolve(values.output) : await mkdtemp(join(measurements, 'report-citations-'));
if (values.output) await mkdir(output);
const scratch = await mkdtemp(join(temp, 'qa-relay-citations-'));
const result = { startedAt: new Date().toISOString(), windows: release(), priorEvidence: oldId,
  provider: '로컬 결정론적 AI와 이전 회차의 인용이 섞인 합성 대역', preparedRequests: [] };
let stack, browser, replacement;
async function inspectProduct() {
  const { source, sha } = await exportProduct(repo, scratch, values.target);
  result.productSha = sha;
  result.backendSha = sha;
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  stack = new LocalProduct({ source, scratch, python, http: [] }, 'report');
  if (values['backend-target']) {
    const previous = join(scratch, 'previous');
    await mkdir(previous);
    const archived = await exportProduct(repo, previous, values['backend-target']);
    stack.backendSource = archived.source;
    result.backendSha = archived.sha;
  }
  await stack.prepare();
  stack.env.QA_AI_ENABLED = '1';
  delete stack.env.QA_ADDITIONAL_DEMOS_DIR;
  for (const name of ['ai', 'backend', 'frontend']) await stack.start(name);
  const fixture = await loadJson(join(source, 'contracts/examples/board.json'));
  const board = await stack.board();
  assert.deepEqual([board.pr, board.reviewState, board.reviewedAt], [fixture.pr, fixture.reviewState, fixture.reviewedAt]);
  const valid = await stack.handoff();
  const prior = await stack.request('/api/evidence/' + oldId, 'Evidence');
  assert.equal(prior.prNumber, board.pr.number);
  assert.notEqual(prior.headSha, valid.headSha);
  assert.equal(valid.summaryMode, 'demo');
  result.priorSha = prior.headSha;
  const ids = valid.evidence.map(item => item.id).sort();
  assert.equal(ids.length, 7);
  assert.deepEqual(ids, fixture.checks.map(check => check.evidenceId).sort());
  assert.deepEqual([valid.prNumber, valid.headSha, valid.reviewState], [board.pr.number, board.pr.headSha, board.reviewState]);
  for (const { id, sourceUrl } of valid.evidence) {
    assert.equal(sourceUrl, '/api/evidence/' + id);
    const original = await stack.request(sourceUrl, 'Evidence');
    assert.deepEqual([original.prNumber, original.headSha, original.id], [board.pr.number, board.pr.headSha, id]);
    if (checkPhase && (original.checkId === 'unit-tests' || original.checkId === 'checkout-flow')) {
      const row = board.checks.find(check => check.evidenceId === id);
      assert.deepEqual([original.checkId, original.status], [row.checkId, row.status]);
      (result.checkedOriginals ??= []).push({ id, checkId: original.checkId, status: original.status, executed: original.executed });
    }
  }
  if (checkPhase) {
    assert.deepEqual(result.checkedOriginals.sort((a, b) => a.id.localeCompare(b.id)), [
      { id: 'ev-checkout-blocked', checkId: 'checkout-flow', status: 'environment_blocked', executed: false },
      { id: 'ev-unit', checkId: 'unit-tests', status: 'passed', executed: true },
    ]);
  }
  assert.ok(!ids.includes(oldId));
  browser = new WindowsBrowser(stack);
  result.browser = (await browser.open()).browser;
  result.healthy = await readWindow(browser.page, stack.origin.frontend);
  assert.deepEqual([result.healthy.mode, result.healthy.displaysPriorCitation, result.healthy.review, result.healthy.sha,
    result.healthy.reviewedAt, result.healthy.checks], ['데모 요약', false, '검토 보류', board.pr.headSha, board.reviewedAt, 7]);
  assert.deepEqual(result.healthy.sources, ids);
  const mixed = structuredClone(valid.summary);
  if (linePhase) {
    let correctLine = '백엔드 판정 · 검토 보류', wrongLine = '백엔드 판정 · 검토 가능';
    if (checkCitation) {
      const unit = board.checks.find(check => check.checkId === 'unit-tests');
      const checkout = board.checks.find(check => check.checkId === 'checkout-flow');
      assert.equal(unit.status, 'passed');
      assert.equal(checkout.status, 'environment_blocked');
      assert.ok(mixed.evidenceIds.includes(unit.evidenceId) && mixed.evidenceIds.includes(checkout.evidenceId));
      correctLine = `필수 검사 ${unit.checkId} · 통과 [${unit.evidenceId}]`;
      wrongLine = `필수 검사 ${unit.checkId} · 통과 [${checkout.evidenceId}]`;
      result.citationFixture = { correctLine, wrongLine, citedCheck: checkout.checkId,
        citedStatus: checkout.status, declaredIds: mixed.evidenceIds };
    } else if (checkResult) {
      const checkout = board.checks.find(check => check.checkId === 'checkout-flow');
      assert.ok(checkout.required && mixed.evidenceIds.includes(checkout.evidenceId));
      correctLine = `필수 검사 ${checkout.checkId} · 환경 차단 [${checkout.evidenceId}]`;
      wrongLine = `필수 검사 ${checkout.checkId} · 통과 [${checkout.evidenceId}]`;
      result.checkResultFixture = { correctLine, wrongLine, citedCheck: checkout.checkId,
        citedStatus: checkout.status, declaredIds: mixed.evidenceIds };
    } else if (scopeStatement) {
      const required = board.checks.filter(row => row.required).map(row => row.checkId).sort();
      assert.deepEqual(required, board.pr.requiredChecks.toSorted());
      const checkout = board.checks.find(row => row.checkId === 'checkout-flow');
      assert.ok(checkout.required && checkout.status === 'environment_blocked');
      assert.deepEqual([required.length, board.checks.length - required.length], [2, 5]);
      if (scopeStatement === 'role') {
        correctLine = `필수 검사 ${checkout.checkId} · 환경 차단 [${checkout.evidenceId}]`;
        wrongLine = correctLine.replace('필수 검사', '선택 검사');
      } else {
        correctLine = '필수 검사 2개, 선택 검사 5개.';
        wrongLine = '필수 검사 1개, 선택 검사 6개.';
      }
      result.scopeFixture = { correctLine, wrongLine, requiredChecks: required, optionalCount: board.checks.length - required.length,
        checkId: checkout.checkId, status: checkout.status, source: checkout.evidenceId };
    } else if (reportTarget) {
      correctLine = `데모 요약 · PR #${board.pr.number} · SHA ${board.pr.headSha} · ${board.reviewedAt}`;
      wrongLine = invalidTargetDate ? correctLine.replace(board.reviewedAt, '2026-02-30T10:06:00Z')
        : correctLine.replace(board.pr.headSha, prior.headSha);
      result.targetFixture = { correctLine, wrongLine, priorEvidence: prior.id, currentEvidence: ids };
    }
    assert.equal(mixed.summary.split('\n').filter(line => line === correctLine).length, 1);
    mixed.summary = mixed.summary.replace(correctLine, wrongLine);
    await stack.stop('ai');
    if (scopeStatement) result.provider = '현재 원본과 상태를 인용하고 필수·선택의 구분 또는 개수 한 줄을 바꾼 로컬 합성 어댑터';
    else if (invalidTargetDate) result.provider = '대상 줄에 달력에 없는 2월 30일을 보낸 로컬 합성 어댑터';
    else if (reportTarget) result.provider = '대상 줄에 같은 PR의 이전 SHA를 보낸 로컬 합성 어댑터';
    else if (checkResult) result.provider = '올바른 결제 환경 차단 원본을 인용하며 통과로 표시한 루프백 합성 어댑터';
    else if (checkCitation) result.provider = '통과한 단위 검사에 같은 SHA의 결제 환경 차단 원본을 연결한 합성 어댑터';
    else result.provider = '현재 원본을 인용하고 판정 한 줄만 반대로 돌려주는 루프백 합성 어댑터';
    replacement = await serveSummary(stack.ports.ai, mixed, result.preparedRequests);
    const network = (scopeStatement || reportTarget || checkResult || checkCitation === 'after') && await observeBrowserRequests(browser.page, stack.origin.frontend, false);
    result.statement = await inspectReviewStatement({ stack, browser, board, output, ids, wrongLine,
      phase: linePhase, previousServer: Boolean(values['backend-target']) });
    if (network) {
      result.browserFetchesThroughSave = network.items.map(({ info }) => [info.method, info.path]);
      assert.deepEqual(result.browserFetchesThroughSave, [['GET', '/api/prs'], ['GET', '/api/prs/42/handoff?include=checks']]);
    }
    assert.equal(result.preparedRequests.length, 2);
    for (const request of result.preparedRequests) {
      assert.deepEqual([request.prNumber, request.sha, request.reviewedAt, request.allowedIds],
        [board.pr.number, board.pr.headSha, board.reviewedAt, ids]);
      if (scopeStatement) assert.deepEqual(request.requiredChecks, result.scopeFixture.requiredChecks);
    }
    await closeSummary(replacement);
    replacement = undefined;
    await stack.start('ai');
    result.restored = await readWindow(browser.page, stack.origin.frontend);
    assert.deepEqual(result.restored, result.healthy);
    return;
  }
  mixed.summary += '\n결제 흐름 관찰 ' + cited;
  mixed.unresolved.push('결제 흐름 원본 확인 ' + cited);
  mixed.nextSteps.push('결제 흐름의 관찰 시각 대조 ' + cited);
  result.fixture = { summaryLine: mixed.summary.split('\n').at(-1), unresolvedLine: mixed.unresolved.at(-1),
    nextStep: mixed.nextSteps.at(-1), declaredIds: mixed.evidenceIds };
  await stack.stop('ai');
  replacement = await serveSummary(stack.ports.ai, mixed, result.preparedRequests);
  const plainResponse = await fetch(stack.origin.frontend + '/api/prs/42/handoff', { signal: AbortSignal.timeout(7000) });
  const plainBytes = Buffer.from(await plainResponse.arrayBuffer());
  await writeFile(join(output, 'plain-report.json'), plainBytes);
  assert.equal(plainResponse.status, 200);
  const report = JSON.parse(plainBytes.toString('utf8'));
  const sections = [report.summary?.summary, ...(report.summary?.unresolved ?? []), ...(report.summary?.nextSteps ?? [])];
  result.plainReport = { mode: report.summaryMode, linesWithPriorCitation: sections.filter(line => line?.includes(cited)).length,
    pr: report.prNumber, review: report.reviewState, sha: report.headSha, reviewedAt: plainResponse.headers.get('QA-Reviewed-At'),
    summaryIsNull: report.summary === null, sources: report.evidence.map(item => item.id).sort() };
  result.detailedWindow = await readWindow(browser.page, stack.origin.frontend);
  assert.equal(result.preparedRequests.length, 2);
  for (const request of result.preparedRequests) assert.deepEqual(request.allowedIds, ids);
  assert.deepEqual(result.plainReport.sources, ids);
  assert.equal(result.plainReport.pr, board.pr.number);
  assert.equal(result.plainReport.review, valid.reviewState);
  assert.equal(result.plainReport.reviewedAt, board.reviewedAt);
  assert.equal(result.plainReport.sha, valid.headSha);
  assert.deepEqual(result.detailedWindow, { ...result.healthy, mode: values.baseline ? '데모 요약' : '요약 미제공',
    displaysPriorCitation: Boolean(values.baseline) });
  const oldBackend = values.baseline || values['backend-target'];
  assert.equal(result.plainReport.mode, oldBackend ? 'demo' : 'unavailable');
  assert.equal(result.plainReport.linesWithPriorCitation, oldBackend ? 3 : 0);
  assert.equal(result.plainReport.summaryIsNull, !oldBackend);
  if (!values.baseline) {
    const folder = join(stack.dir, 'download');
    await mkdir(folder);
    await browser.page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
    await browser.page.click('#save-report');
    const { path, bytes } = await readCompletedDownload(folder);
    await writeFile(join(output, basename(path)), bytes);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const basisTime = board.reviewedAt.replace('T', ' ').replace(/Z$/, ' UTC');
    assert.ok(text.includes('요약 미제공') && text.includes('검토 보류') && text.includes(valid.headSha) && text.includes(basisTime));
    const priorIdOccurrences = text.split(oldId).length - 1;
    const savedIds = [...new Set(Array.from(text.matchAll(/\/api\/evidence\/([a-z0-9_-]+)/g), match => match[1]))].sort();
    assert.equal(priorIdOccurrences, 0);
    assert.deepEqual(savedIds, ids);
    assert.equal(result.preparedRequests.length, 2);
    result.savedFile = { name: basename(path), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      priorIdOccurrences, priorCitationPresent: false, currentSources: savedIds.length, sourceIds: savedIds, mode: '요약 미제공' };
    await closeSummary(replacement);
    replacement = undefined;
    await stack.start('ai');
    result.restored = await readWindow(browser.page, stack.origin.frontend);
    assert.deepEqual(result.restored, result.healthy);
  }
}
try {
  await inspectProduct();
  result.verified = true;
} catch (error) {
  result.verified = false;
  result.error = String(error.message).replaceAll(scratch, '<임시 실행 폴더>');
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    if (replacement) await closeSummary(replacement);
    await stack?.close();
    result.finishedAt = new Date().toISOString();
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    if (linePhase) console.log(output, result.statement?.window, result.verified);
    else console.log(output, result.plainReport?.mode, result.plainReport?.linesWithPriorCitation);
    const path = await realpath(scratch);
    assert.equal(dirname(path).toLowerCase(), temp.toLowerCase());
    assert.match(basename(path), /^qa-relay-citations-[a-z0-9]+$/i);
    await rm(path, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}
