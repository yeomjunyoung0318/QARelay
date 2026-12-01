import { evidencePath } from '../../api.mjs';
import { checkBadge, commitSha, element, evidenceLink, formatUtc, viewTitle } from '../../presentation.mjs';

export function renderHistory(container, board) {
  const groups = new Map();
  for (const event of board.history) {
    if (!groups.has(event.checkId)) groups.set(event.checkId, []);
    groups.get(event.checkId).push(event);
  }
  container.replaceChildren(viewTitle('재실행 이력'), element('p', 'small mt-1 text-body-secondary',
    `검사 ${groups.size}개 · 수신 이벤트 ${board.history.length}건`));
  if (!groups.size) {
    container.append(element('p', 'text-body-secondary', '수신한 검사 이벤트가 없습니다.'));
    return;
  }
  const list = element('div', 'list-group');
  for (const [checkId, events] of groups) {
    const group = element('details', 'list-group-item p-0');
    group.open = events.length > 1;
    group.append(element('summary', 'p-3 fw-semibold', checkId,
      element('span', 'ms-2 fw-normal small text-body-secondary', `이벤트 ${events.length}건`)));
    const ordered = events.toSorted((a, b) => {
      const currentFirst = Number(b.headSha === board.pr.headSha) - Number(a.headSha === board.pr.headSha);
      return currentFirst || a.headSha.localeCompare(b.headSha) || b.attempt - a.attempt || b.sequence - a.sequence;
    });
    const attempts = element('ol', 'list-unstyled mb-0');
    for (const event of ordered) {
      attempts.append(element('li', 'border-top bg-body-tertiary px-3 py-3',
        element('div', 'd-flex flex-wrap align-items-center gap-2 mb-2',
          element('strong', 'small', `${event.attempt}차 · 순번 ${event.sequence}`),
          checkBadge(event.status), element('span', 'small text-body-secondary', formatUtc(event.observedAt))),
        element('div', 'small', event.headSha === board.pr.headSha ? '대상 SHA ' : '이전 SHA ',
          commitSha(event.headSha)),
        element('div', 'small text-body-secondary mt-1', '이벤트 ', event.eventId, ' · 제출 원본 ',
          evidenceLink(event.evidenceId, evidencePath(event.evidenceId)))));
    }
    group.append(attempts);
    list.append(group);
  }
  container.append(list);
}
