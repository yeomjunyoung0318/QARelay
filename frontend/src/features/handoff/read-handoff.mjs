import { evidencePath, requestJson, requestJsonResponse } from '../../api.mjs';
import { isReviewedAt } from '../../reviewed-at.mjs';

export async function readHandoff(pr, signal) {
  const path = `/api/prs/${pr.number}`;
  const { value: report, headers } = await requestJsonResponse(path + '/handoff', { signal });
  signal.throwIfAborted();
  if (report.prNumber !== pr.number || report.headSha !== pr.headSha ||
      !['on_hold', 'reviewable'].includes(report.reviewState)) {
    throw new Error('대상 PR, SHA 또는 검토 상태를 확인할 수 없습니다. 보드를 다시 조회하세요.');
  }
  const reviewedAt = headers.get('QA-Reviewed-At');
  if (isReviewedAt(reviewedAt)) return { report, reviewedAt };

  const board = await requestJson(path, { signal });
  signal.throwIfAborted();
  if (board.pr?.number !== pr.number || board.pr.headSha !== pr.headSha || board.reviewState !== report.reviewState ||
      !isReviewedAt(board.reviewedAt) || !sameChecksAndSources(board.checks, report)) {
    throw new Error('조회 사이에 자료가 달라졌거나 근거를 확인할 수 없습니다. 보드를 다시 조회하세요.');
  }
  return { report, reviewedAt: board.reviewedAt };
}

function sameChecksAndSources(checks, report) {
  if (!Array.isArray(checks) || !Array.isArray(report.scope) || !Array.isArray(report.evidence)) return false;
  const scope = new Set(report.scope);
  if (scope.size !== report.scope.length || scope.size !== checks.length) return false;
  const sources = new Map();
  for (const source of report.evidence) {
    if (!source || !evidencePath(source.id) || evidencePath(source.id) !== source.sourceUrl || sources.has(source.id)) return false;
    sources.set(source.id, source.sourceUrl);
  }
  for (const check of checks) {
    if (!check || !scope.delete(check.checkId)) return false;
    if (check.evidenceId === null && check.sourceUrl === null) continue;
    if (!sources.has(check.evidenceId) || sources.get(check.evidenceId) !== check.sourceUrl) return false;
    sources.delete(check.evidenceId);
  }
  return sources.size === 0;
}
