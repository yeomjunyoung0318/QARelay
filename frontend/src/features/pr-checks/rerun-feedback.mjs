import { isCommitSha, isIdentifier } from '../../api.mjs';
import { validCheckRow } from '../../check-row.mjs';
import { reviewStates } from '../../presentation.mjs';
import { isReviewedAt } from '../../reviewed-at.mjs';

export function readBoardBaseline(board, number, allowOverview) {
  const overview = Object.hasOwn(board, 'historyEventIds');
  const validHistory = overview ? allowOverview && !Object.hasOwn(board, 'history') : Array.isArray(board.history);
  if (board.pr?.number !== number || !Array.isArray(board.checks) || !validHistory) {
    throw new Error('선택한 PR의 보드 응답을 확인할 수 없습니다.');
  }
  return overview ? overviewEventIds(board.historyEventIds) : board;
}

export function rerunEventIds(board, pr, allowOverview) {
  if (!isCommitSha(board.pr?.headSha) || board.pr.headSha !== pr.headSha) {
    throw new Error('직전 화면과 응답의 대상 SHA가 일치하는지 확인할 수 없습니다.');
  }
  const baseline = readBoardBaseline(board, pr.number, allowOverview);
  if (!reviewStates.has(board.reviewState) || !isReviewedAt(board.reviewedAt) || !board.checks.every(validCheckRow)) {
    throw new Error('재실행 응답의 판정, 기준 시각 또는 검사 결과를 확인할 수 없습니다.');
  }
  return historyEventIds(baseline);
}

export function describeRerun(baseline, currentIds, checkedAtClick) {
  const previousIds = historyEventIds(baseline);
  let retained = 0;
  for (const id of currentIds) {
    if (previousIds.has(id)) retained++;
  }
  if (retained !== previousIds.size) throw new Error('직전 화면에서 확인한 검사 이벤트가 응답 이력에서 누락됐습니다.');
  const added = currentIds.size - retained;
  const change = added === 0 ? '새로 보이는 검사 이벤트가 없습니다.'
    : `검사 이벤트 ${added.toLocaleString('ko-KR')}건이 새로 보입니다.`;
  const since = checkedAtClick ? '재실행 직전 조회 이후' : '이전 화면 이후';
  return `${since} ${change} 현재 이력 ${currentIds.size.toLocaleString('ko-KR')}건입니다.`;
}

export function overviewEventIds(values) {
  if (!Array.isArray(values)) throw new Error('검사 이벤트 이력을 읽을 수 없습니다.');
  const ids = new Set(values);
  if (ids.size !== values.length || !values.every(isIdentifier)) {
    throw new Error('검사 이벤트의 PR 또는 식별자를 대조할 수 없습니다.');
  }
  return ids;
}

export function historyEventIds(board) {
  if (board instanceof Set) return board;
  if (!Array.isArray(board.history) || Object.hasOwn(board, 'historyEventIds')) {
    throw new Error('검사 이벤트 이력을 읽을 수 없습니다.');
  }
  const ids = new Set();
  for (const event of board.history) {
    if (event?.prNumber !== board.pr.number || !isIdentifier(event.eventId) || ids.has(event.eventId)) {
      throw new Error('검사 이벤트의 PR 또는 식별자를 대조할 수 없습니다.');
    }
    ids.add(event.eventId);
  }
  return ids;
}
