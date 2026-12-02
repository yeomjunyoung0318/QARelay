import { boardUrl, evidencePath, readSubmittedAttempt } from '../../api.mjs';
import { compareRanksDescending } from '../../check-rank.mjs';
import { checkBadge, commitSha, element, evidenceLink, formatUtc, viewTitle } from '../../presentation.mjs';

const initialEventLimit = 5;

export function renderHistory(container, board, params = new URLSearchParams()) {
  const target = readSubmittedAttempt(params, board.pr.number);
  if (target !== undefined) return renderSubmittedHistory(container, board, target);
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
    const group = historyGroup(checkId, events.length, events.length > 1);
    const ordered = events.toSorted((a, b) => {
      const currentFirst = Number(b.headSha === board.pr.headSha) - Number(a.headSha === board.pr.headSha);
      return currentFirst || a.headSha.localeCompare(b.headSha) ||
        compareRanksDescending(a.attempt, b.attempt) || compareRanksDescending(a.sequence, b.sequence);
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

function historyGroup(label, count, open) {
  const group = element('details', 'list-group-item p-0',
    element('summary', 'p-3 fw-semibold', label,
      element('span', 'ms-2 fw-normal small text-body-secondary', `이벤트 ${count}건`)));
  group.open = open;
  return group;
}

function renderSubmittedHistory(container, board, target) {
  const firstOpen = !container.childElementCount;
  const all = element('a', 'small link-offset-2', '전체 이력 보기');
  all.href = boardUrl(board.pr.number, 'history');
  container.replaceChildren(viewTitle('제출 이력'));
  let events = [];
  if (target) {
    container.append(element('p', 'small text-body-secondary my-2', `PR #${board.pr.number} · `,
      target.headSha === board.pr.headSha ? '대상 SHA ' : '이전 SHA ', commitSha(target.headSha)));
    events = board.history.filter(event => event.prNumber === board.pr.number && event.headSha === target.headSha &&
      event.checkId === target.checkId && String(event.attempt) === target.attempt);
  }
  if (!events.length) {
    const status = element('p', 'my-3', target ? `${target.checkId} ${target.attempt}차에 일치하는 제출이 없습니다.` :
      '제출 이력의 대상을 확인할 수 없습니다.');
    status.tabIndex = -1;
    container.append(status, all);
    if (firstOpen) status.focus();
    return;
  }
  const group = historyGroup(`${target.checkId} · ${target.attempt}차`, events.length, true);
  const summary = group.querySelector('summary');
  summary.classList.add('focus-ring');
  const rows = element('ol', 'list-unstyled mb-0');
  for (const event of events.toSorted((a, b) => compareRanksDescending(a.sequence, b.sequence))) {
    rows.append(historyRow(event, board.pr.headSha));
  }
  group.append(rows);
  container.append(element('p', 'small mb-2', '각 순번은 제출 당시의 관찰 결과를 표시합니다.'),
    element('div', 'list-group mb-3', group), all);
  if (firstOpen) summary.focus();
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
