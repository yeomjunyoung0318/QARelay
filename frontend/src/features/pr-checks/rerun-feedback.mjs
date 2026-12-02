import { isCommitSha, isIdentifier } from '../../api.mjs';

export function describeRerun(pr, next, baseline, checkedAtClick) {
  const target = next.pr;
  if (!target || target.number !== pr.number || target.headSha !== pr.headSha ||
      !isCommitSha(target.headSha)) {
    throw new Error('직전 화면과 응답의 PR과 대상 SHA가 일치하는지 확인할 수 없습니다.');
  }
  const previousIds = baseline instanceof Set ? baseline : historyEventIds(baseline);
  const currentIds = historyEventIds(next);
  let added = 0;
  for (const id of currentIds) {
    if (!previousIds.has(id)) added++;
  }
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
