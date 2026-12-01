import { checkBadge, checkStates, element, evidenceLink, viewTitle } from '../../presentation.mjs';

const reasons = new Map([
  ['missing_event', '대상 SHA의 검사 이벤트 없음'],
  ['evidence_missing', '원본 소실'],
  ['evidence_mismatch', '이벤트와 원본 불일치'],
  ['not_check_result', '상위 작업의 결과만 확인됨'],
  ['not_executed', '개별 실행 미확인'],
]);

export function renderChecks(container, checks, filters) {
  const requiredCount = checks.filter(row => row.required === true).length;
  const heading = element('div', '', viewTitle('대상 커밋의 검사'),
    element('p', 'text-body-secondary small mt-1 mb-0',
      `필수 ${requiredCount}개 · 선택 ${checks.length - requiredCount}개`));

  const scope = filterSelect('검사 범위', [['all', '전체 검사'], ['required', '필수만'], ['optional', '선택만']], filters.scope);
  const status = filterSelect('검사 상태', [['all', '모든 상태'],
    ...Array.from(checkStates, ([value, [label]]) => [value, label])], filters.status);
  const controls = element('div', 'd-flex gap-2', scope, status);
  const count = element('span', 'visually-hidden');
  count.setAttribute('role', 'status');
  const table = element('table', 'checks-table table table-hover align-middle mb-0');
  table.setAttribute('aria-label', '현재 검사 결과');
  const header = element('tr', '');
  for (const name of ['검사', '실행 결과', '최근 시도', '원본 근거']) {
    const th = element('th', 'small text-body-secondary fw-semibold', name);
    th.scope = 'col';
    header.append(th);
  }
  const tbody = element('tbody', '');
  table.append(element('thead', 'table-light', header), tbody);
  const empty = element('p', 'p-3 mb-0 text-body-secondary', '조건에 맞는 검사가 없습니다.');
  const redraw = () => {
    filters.scope = scope.value;
    filters.status = status.value;
    const visible = checks.filter(row =>
      (scope.value === 'all' || row.required === (scope.value === 'required')) &&
      (status.value === 'all' || status.value === row.status));
    tbody.replaceChildren(...visible.map(checkRow));
    empty.hidden = visible.length > 0;
    table.hidden = visible.length === 0;
    count.textContent = `검사 ${visible.length}개 표시`;
  };
  scope.addEventListener('change', redraw);
  status.addEventListener('change', redraw);
  container.replaceChildren(
    element('div', 'd-flex flex-wrap align-items-center justify-content-between gap-3 mb-3', heading, controls),
    count, element('div', 'card overflow-hidden', table, empty));
  redraw();
}

function filterSelect(label, options, initial) {
  const select = element('select', 'form-select form-select-sm w-auto');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) select.add(new Option(text, value));
  select.value = initial;
  return select;
}

function checkRow(row) {
  const name = element('td', '', element('span', 'fw-semibold', row.checkId),
    element('span', 'd-block small text-body-secondary', row.required ? '필수' : '선택'));
  const state = element('td', '', checkBadge(row.status));
  if (row.reason !== 'observed') state.append(element('span', 'd-block small mt-1 text-body-secondary',
    reasons.get(row.reason) ?? '사유 미확인'));
  const attempt = row.attempt === null ? '시도 없음' : `${row.attempt}차`;
  return element('tr', '', name, state, element('td', 'small', attempt),
    element('td', '', evidenceLink(row.evidenceId, row.sourceUrl)));
}
