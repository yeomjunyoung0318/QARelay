import { isCommitSha, isIdentifier, requestJson, requestJsonResponse, verifiedEvidencePath } from '../../api.mjs';
import { isPositiveRank } from '../../check-rank.mjs';
import { checkReasons, checkStates } from '../../presentation.mjs';
import { isReviewedAt } from '../../reviewed-at.mjs';

export async function readHandoff(pr, signal) {
  const path = `/api/prs/${pr.number}`;
  const { value, headers } = await requestJsonResponse(path + '/handoff?include=checks', { signal });
  signal.throwIfAborted();
  const detailed = Object.hasOwn(value, 'report') || Object.hasOwn(value, 'checks');
  const report = detailed ? value.report : value;
  if (report?.schemaVersion !== 1 || report.prNumber !== pr.number || report.headSha !== pr.headSha ||
      !isCommitSha(report.headSha) || !['on_hold', 'reviewable'].includes(report.reviewState)) {
    throw new Error('대상 PR, SHA 또는 검토 상태를 확인할 수 없습니다. 보드를 다시 조회하세요.');
  }
  if (!isReviewedAt(report.generatedAt)) throw new Error('보고서 생성 시각을 확인할 수 없습니다. 보드를 다시 조회하세요.');
  const reviewedAt = headers.get('QA-Reviewed-At');
  if (detailed) {
    if (!isReviewedAt(reviewedAt) || !validReportChecks(value)) {
      throw new Error('보고서의 기준 시각이나 검사별 결과와 원본 근거를 확인할 수 없습니다. 보드를 다시 조회하세요.');
    }
    return { report, reviewedAt, checks: value.checks };
  }
  if (isReviewedAt(reviewedAt)) return { report, reviewedAt };

  const board = await requestJson(path, { signal });
  signal.throwIfAborted();
  if (board.pr?.number !== pr.number || board.pr.headSha !== pr.headSha || board.reviewState !== report.reviewState ||
      !isReviewedAt(board.reviewedAt) || !sameChecksAndSources(board.checks, report)) {
    throw new Error('조회 사이에 자료가 달라졌거나 근거를 확인할 수 없습니다. 보드를 다시 조회하세요.');
  }
  return { report, reviewedAt: board.reviewedAt, board };
}

function validReportChecks(details) {
  const { report, checks } = details;
  if (!hasExactFields(details, ['schemaVersion', 'report', 'checks']) ||
      !hasExactFields(report, ['schemaVersion', 'prNumber', 'headSha', 'generatedAt', 'reviewState',
        'scope', 'unverified', 'evidence', 'summaryMode', 'summary'])) return false;
  if (!['demo', 'unavailable'].includes(report.summaryMode) || !sameChecksAndSources(checks, report)) return false;
  const scope = new Set(report.scope);
  if (!Array.isArray(report.unverified) || new Set(report.unverified).size !== report.unverified.length ||
      !report.unverified.every(id => scope.has(id))) return false;
  if (!report.evidence.every(source => hasExactFields(source, ['id', 'sourceUrl']))) return false;
  return checks.every(validCheckRow);
}

function validCheckRow(check) {
  if (!hasExactFields(check, ['checkId', 'required', 'status', 'reason', 'attempt', 'evidenceId', 'sourceUrl']) ||
      !isIdentifier(check.checkId) || typeof check.required !== 'boolean' ||
      !checkStates.has(check.status) || !checkReasons.has(check.reason)) return false;
  if (check.attempt !== null && !isPositiveRank(check.attempt)) return false;
  if (check.status === 'passed' || check.status === 'failed') {
    return check.reason === 'observed' && check.attempt !== null && check.evidenceId !== null;
  }
  return true;
}

function hasExactFields(record, fields) {
  return Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

function sameChecksAndSources(checks, report) {
  if (!Array.isArray(checks) || !Array.isArray(report.scope) || !Array.isArray(report.evidence)) return false;
  const scope = new Set(report.scope);
  if (scope.size !== report.scope.length || scope.size !== checks.length) return false;
  const sources = new Map();
  for (const source of report.evidence) {
    if (!source || !verifiedEvidencePath(source.id, source.sourceUrl) || sources.has(source.id)) return false;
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
