import { evidencePath } from '../../api.mjs';
import { checkBadge, commitSha, element, evidenceLink, formatUtc, viewTitle } from '../../presentation.mjs';

const initialEventLimit = 5;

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
    for (const event of ordered.slice(0, initialEventLimit)) {
      attempts.append(historyRow(event, board.pr.headSha));
    }
    if (ordered.length > initialEventLimit) {
      group.append(historyToggle(checkId, attempts, ordered.slice(initialEventLimit), board.pr.headSha));
    }
    group.append(attempts);
    list.append(group);
  }
  container.append(list);
}

function historyToggle(checkId, attempts, remaining, headSha) {
  const lastPreviewRow = attempts.lastElementChild;
  const more = `나머지 ${remaining.length}건 펼치기`;
  const label = element('span', '', more);
  const button = element('button', 'btn btn-sm btn-outline-secondary ms-3 mb-3',
    element('span', 'visually-hidden', `${checkId} 검사 기록 `), label);
  button.type = 'button';
  attempts.id = 'history-events-' + checkId;
  button.setAttribute('aria-controls', attempts.id);
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => {
    const expand = button.getAttribute('aria-expanded') === 'false';
    if (expand) {
      const rows = document.createDocumentFragment();
      for (const event of remaining) rows.append(historyRow(event, headSha));
      attempts.append(rows);
    } else {
      while (lastPreviewRow.nextElementSibling) lastPreviewRow.nextElementSibling.remove();
    }
    label.textContent = expand ? `처음 ${initialEventLimit}건으로 줄이기` : more;
    button.setAttribute('aria-expanded', String(expand));
  });
  return button;
}

function historyRow(event, headSha) {
  const source = evidenceLink(event.evidenceId, evidencePath(event.evidenceId));
  source.classList.add('d-inline-block', 'mw-100');
  return element('li', 'border-top bg-body-tertiary px-3 py-3',
    element('div', 'd-flex flex-wrap align-items-center gap-2 mb-2',
      element('strong', 'small', `${event.attempt}차 · 순번 ${event.sequence}`),
      checkBadge(event.status), element('span', 'small text-body-secondary', formatUtc(event.observedAt))),
    element('div', 'small', event.headSha === headSha ? '대상 SHA ' : '이전 SHA ', commitSha(event.headSha)),
    element('div', 'small text-body-secondary mt-1', '이벤트 ', event.eventId, ' · 제출 원본 ', source));
}
