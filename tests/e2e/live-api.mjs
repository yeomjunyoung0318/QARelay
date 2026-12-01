import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertPortsClosed, loadJson } from './local-product.mjs';

function reportFacts(report) {
  const { generatedAt, summary, summaryMode, ...facts } = report;
  return facts;
}

async function readOriginals(stack, links) {
  const originals = {};
  for (const { id, sourceUrl } of links) {
    assert.match(id, /^[a-z0-9][a-z0-9_-]{0,63}$/);
    assert.equal(sourceUrl, '/api/evidence/' + id);
    const source = await stack.request(sourceUrl, 'Evidence');
    assert.equal(source.id, id);
    originals[id] = source;
  }
  return originals;
}

export async function verifyInitialBoard(ctx) {
  const { stack, demo } = ctx;
  const list = await stack.request('/api/prs', 'PrList');
  assert.deepEqual(list.prs, [demo.pr]);
  const board = await stack.board();
  assert.deepEqual(board.pr, demo.pr);
  assert.equal(board.reviewState, 'on_hold');
  const expected = await loadJson(join(ctx.source, 'contracts/examples/board.json'));
  const byId = (rows, key) => Object.fromEntries(rows.map(row => [row[key], row]));
  assert.equal(board.checks.length, 7);
  assert.equal(board.history.length, 8);
  assert.deepEqual(byId(board.checks, 'checkId'), byId(expected.checks, 'checkId'));
  assert.deepEqual(byId(board.history, 'eventId'), byId(demo.initialEvents, 'eventId'));
  assert.equal(board.reviewedAt, expected.reviewedAt);
  ctx.baseline = board;
  return { pr: 42, headSha: board.pr.headSha, review: board.reviewState, checks: board.checks.length,
    states: board.checks.map(row => row.status).sort(), history: board.history.length };
}

export async function verifyInitialReport(ctx) {
  const { stack, baseline } = ctx;
  const report = await stack.handoff();
  const expected = await loadJson(join(ctx.source, 'contracts/examples/handoff.json'));
  assert.equal(report.prNumber, 42);
  assert.equal(report.reviewState, baseline.reviewState);
  assert.equal(report.headSha, baseline.pr.headSha);
  assert.deepEqual([...report.scope].sort(), expected.scope.sort());
  assert.deepEqual([...report.unverified].sort(), expected.unverified.sort());
  assert.equal(report.summaryMode, 'demo');
  assert.deepEqual(report.evidence.map(e => e.id).sort(), expected.evidence.map(e => e.id).sort());
  const originals = await readOriginals(stack, report.evidence);
  for (const source of Object.values(originals)) {
    assert.equal(source.headSha, baseline.pr.headSha);
    assert.deepEqual(source, await loadJson(join(stack.evidence, source.id + '.json')));
  }
  const previous = await stack.request('/api/evidence/ev-previous-checkout', 'Evidence');
  assert.notEqual(previous.headSha, baseline.pr.headSha);
  assert.equal(previous.status, 'passed');
  assert.equal(previous.executed, true);
  assert.ok(report.summary.evidenceIds.length > 0);
  for (const id of report.summary.evidenceIds) assert.ok(Object.hasOwn(originals, id));
  const input = { schemaVersion: 1, prNumber: 42, headSha: baseline.pr.headSha, reviewedAt: baseline.reviewedAt,
    reviewState: baseline.reviewState, checks: baseline.checks.map(({ checkId, required, status, evidenceId }) =>
      ({ checkId, required, status, evidenceId })) };
  const output = await stack.request('/v1/summaries', 'SummaryOutput', { method: 'POST', body: input, service: 'ai' });
  assert.deepEqual(output, report.summary);
  ctx.initialReport = report;
  return { scope: report.scope, unverified: report.unverified, validOriginals: Object.keys(originals).length,
    previousOriginal: previous.id, citedIds: output.evidenceIds };
}

export async function stopSummary(ctx) {
  const { stack, rerunBoard, rerunReport } = ctx;
  const before = await readOriginals(stack, rerunReport.evidence);
  assert.equal(Object.keys(before).length, 7);
  await stack.stop('ai');
  await assertPortsClosed({ ai: stack.ports.ai });
  const offline = await stack.handoff();
  assert.equal(offline.summaryMode, 'unavailable');
  assert.equal(offline.summary, null);
  assert.deepEqual(reportFacts(offline), reportFacts(rerunReport));
  assert.deepEqual(await stack.board(), rerunBoard);
  assert.deepEqual(await readOriginals(stack, offline.evidence), before);
  ctx.offlineReport = offline;
  return { aiListening: false, review: offline.reviewState, verifiedIdenticalOriginals: 7, history: rerunBoard.history.length };
}

export async function restoreSummary(ctx) {
  const pid = await ctx.stack.start('ai');
  const report = await ctx.stack.handoff();
  assert.equal(report.summaryMode, 'demo');
  assert.deepEqual(report.summary, ctx.rerunReport.summary);
  assert.deepEqual(reportFacts(report), reportFacts(ctx.offlineReport));
  assert.deepEqual(await ctx.stack.board(), ctx.rerunBoard);
  return { newAiPid: pid, mode: report.summaryMode, originals: report.evidence.length, review: report.reviewState };
}
