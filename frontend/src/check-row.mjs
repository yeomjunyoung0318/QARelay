import { hasExactFields, isIdentifier, verifiedEvidencePath } from './api.mjs';
import { isPositiveRank } from './check-rank.mjs';
import { checkReasons, checkStates } from './presentation.mjs';

export function validCheckRow(check) {
  if (!hasExactFields(check, ['checkId', 'required', 'status', 'reason', 'attempt', 'evidenceId', 'sourceUrl']) ||
      !isIdentifier(check.checkId) || typeof check.required !== 'boolean' ||
      !checkStates.has(check.status) || !checkReasons.has(check.reason)) return false;
  if (check.attempt !== null && !isPositiveRank(check.attempt)) return false;
  const hasSource = check.evidenceId !== null || check.sourceUrl !== null;
  if (hasSource && !verifiedEvidencePath(check.evidenceId, check.sourceUrl)) return false;
  if (check.status === 'passed' || check.status === 'failed') {
    return check.reason === 'observed' && check.attempt !== null && check.evidenceId !== null;
  }
  return true;
}
