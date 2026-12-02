import { submittedHistoryUrl } from '../../api.mjs';
import { isPositiveRank } from '../../check-rank.mjs';
import { checkBadge, checkReasons, checkStates, element, evidenceLink, viewTitle } from '../../presentation.mjs';

const checkScopes = new Map([['required', '필수만'], ['optional', '선택만']]);

export function readCheckFilters(params) {
  function selection(key, choices) {
    const values = params.getAll(key);
    return values.length === 1 && choices.has(values[0]) ? values[0] : 'all';
  }
  return { scope: selection('scope', checkScopes), status: selection('status', checkStates) };
}

export function renderChecks(container, checks, filters, pr, onFilterChange) {
  const requiredChecks = checks.filter(row => row.required === true);
  const passedRequiredCount = requiredChecks.filter(row => row.status === 'passed').length;
  const heading = element('div', '', viewTitle('대상 커밋의 검사'),
    element('p', 'text-body-secondary small mt-1 mb-0',
      `필수 검사 ${requiredChecks.length}개 중 ${passedRequiredCount}개 통과 · 선택 검사 ${checks.length - requiredChecks.length}개`));

  const scope = filterSelect('검사 범위', [['all', '전체 검사'], ...checkScopes], filters.scope);
  const status = filterSelect('검사 상태', [['all', '모든 상태'],
    ...Array.from(checkStates, ([value, [label]]) => [value, label])], filters.status);
  const controls = element('div', 'd-flex gap-2', scope, status);
  const count = element('span', 'visually-hidden');
  count.setAttribute('role', 'status');
  const table = createCheckTable('현재 검사 결과');
  const empty = element('p', 'p-3 mb-0 text-body-secondary', '조건에 맞는 검사가 없습니다.');
  if (checks.length > 0) {
    const reset = element('button', 'btn btn-sm btn-outline-secondary ms-2', '필터 해제');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      scope.value = 'all';
      status.value = 'all';
      changeFilters();
      scope.focus();
    });
    empty.append(reset);
  }
  const redraw = () => {
    const visible = checks.filter(row =>
      (scope.value === 'all' || row.required === (scope.value === 'required')) &&
      (status.value === 'all' || status.value === row.status));
    table.tBodies[0].replaceChildren(...visible.map(row => checkRow(row, pr)));
    empty.hidden = visible.length > 0;
    table.hidden = visible.length === 0;
    count.textContent = `검사 ${visible.length}개 표시`;
  };
  function changeFilters() {
    redraw();
    onFilterChange({ scope: scope.value, status: status.value });
  }
  scope.addEventListener('change', changeFilters);
  status.addEventListener('change', changeFilters);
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

export function createCheckTable(label, checks = [], pr) {
  const table = element('table', 'checks-table table table-hover align-middle mb-0');
  table.setAttribute('aria-label', label);
  const header = element('tr', '');
  for (const name of ['검사', '실행 결과', '최근 시도', '원본 근거']) {
    const th = element('th', 'small text-body-secondary fw-semibold', name);
    th.scope = 'col';
    header.append(th);
  }
  table.append(element('thead', 'table-light', header), element('tbody', '', ...checks.map(row => checkRow(row, pr))));
  return table;
}

export function checkRowLabels(row) {
  const recordedWithoutSource = row.evidenceId === null && row.sourceUrl === null && row.reason !== 'missing_event' &&
    isPositiveRank(row.attempt);
  return {
    scope: row.required ? '필수' : '선택',
    reason: row.reason === 'observed' ? '' : (checkReasons.get(row.reason) ?? '사유 미확인'),
    attempt: row.attempt === null ? '시도 없음' : `${row.attempt}차`,
    sourceNotice: recordedWithoutSource ? '유효한 원본 없음' : '',
  };
}

function checkRow(row, pr) {
  const { scope, reason, attempt, sourceNotice } = checkRowLabels(row);
  const name = element('td', '', element('span', 'fw-semibold', row.checkId),
    element('span', 'd-block small text-body-secondary', scope));
  const state = element('td', '', checkBadge(row.status));
  if (reason) state.append(element('span', 'd-block small mt-1 text-body-secondary', reason));
  return element('tr', '', name, state, element('td', 'small', attempt), sourceCell(row, pr, sourceNotice));
}

function sourceCell(row, pr, sourceNotice) {
  if (!sourceNotice) return element('td', '', evidenceLink(row.evidenceId, row.sourceUrl));
  const cell = element('td', '', element('span', 'd-block text-body-secondary', sourceNotice));
  const url = submittedHistoryUrl(pr, row.checkId, row.attempt);
  if (!url) return cell;
  const link = element('a', 'small link-offset-2', '제출 이력 보기');
  link.href = url;
  link.setAttribute('aria-label', `${row.checkId} ${row.attempt}차 제출 이력 보기`);
  cell.append(link);
  return cell;
}
