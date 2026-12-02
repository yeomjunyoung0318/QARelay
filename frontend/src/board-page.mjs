import { boardUrl, isCommitSha, requestJson } from './api.mjs';
import { commitSha, element, formatUtc, reviewBadge, viewTitle } from './presentation.mjs';
import { readCheckFilters, renderChecks } from './features/pr-checks/check-results.mjs';
import { renderHistory } from './features/pr-checks/run-history.mjs';
import { describeRerun, historyEventIds, overviewEventIds } from './features/pr-checks/rerun-feedback.mjs';
import { enableEvidenceDialog } from './features/pr-checks/evidence-dialog.mjs';
import { renderHandoff } from './features/handoff/report.mjs';
import { readHandoff } from './features/handoff/read-handoff.mjs';

const byId = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const view = ['history', 'handoff'].includes(params.get('view')) ? params.get('view') : 'checks';
let filters = view === 'checks' ? readCheckFilters(params) : undefined;
let displayedPr;
let rerunBaseline;
let reportRequest;
let rerunRequest;

enableEvidenceDialog(byId('evidence-dialog'));
window.addEventListener('pagehide', () => {
  byId('save-report')?.remove();
  reportRequest?.abort();
  if (rerunRequest) {
    rerunRequest.controller.abort();
    showRerunRecovery(displayedPr.number, rerunRequest.posted
      ? '재실행 결과 미확인 · 화면 이동으로 요청이 중단됐습니다.'
      : '화면 이동으로 대상 확인이 중단되어 재실행 요청을 보내지 않았습니다.');
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted && view === 'handoff') location.reload();
});
byId('rerun').addEventListener('click', rerunDemo);
byId('pr-select').addEventListener('change', event => { location.href = boardUrl(event.target.value, view); });
openBoard().catch(error => {
  byId('board').hidden = true;
  byId('page-status').hidden = false;
  const retry = element('a', 'btn btn-sm btn-outline-primary ms-2', '다시 조회');
  retry.href = location.href;
  byId('page-status').replaceChildren(error.message, retry);
});

async function openBoard() {
  const { prs } = await requestJson('/api/prs');
  if (!Array.isArray(prs)) throw new Error('PR 목록 형식을 확인할 수 없습니다.');
  const requested = params.get('pr');
  const selected = requested === null ? prs[0] : prs.find(pr => String(pr.number) === requested);
  renderPrList(prs, selected);
  if (!prs.length) {
    byId('page-status').textContent = '등록된 풀 리퀘스트가 없습니다.';
    return;
  }
  if (!selected) throw new Error('선택한 PR이 목록에 없습니다. 다른 PR을 선택하세요.');
  if (view === 'handoff') {
    showTarget(selected);
    return loadReport(selected);
  }
  byId('page-status').textContent = '검사 결과를 불러오는 중입니다.';
  const checksFirst = view === 'checks';
  const board = await requestJson(`/api/prs/${selected.number}${checksFirst ? '?include=checks' : ''}`);
  showBoard(board, selected.number, checksFirst);
}

function renderPrList(prs, selected) {
  const select = byId('pr-select');
  const links = [];
  select.replaceChildren();
  if (!selected) select.add(new Option('PR 선택', ''));
  for (const pr of prs) {
    if (!Number.isSafeInteger(pr.number) || pr.number < 1) throw new Error('PR 번호 형식을 확인할 수 없습니다.');
    const link = element('a', 'list-group-item list-group-item-action text-break',
      element('span', 'small fw-semibold d-block', `PR #${pr.number}`),
      element('span', 'small', pr.title));
    link.href = boardUrl(pr.number, view);
    if (pr.number === selected?.number) {
      link.classList.add('list-group-item-primary');
      link.setAttribute('aria-current', 'true');
    }
    links.push(link);
    select.add(new Option(`#${pr.number} · ${pr.title}`, String(pr.number)));
  }
  if (selected) select.value = String(selected.number);
  select.disabled = !prs.length;
  byId('pr-links').replaceChildren(...links);
}

function showTarget(pr) {
  displayedPr = pr;
  byId('pr-title').textContent = pr.title;
  byId('pr-number').textContent = `PR #${pr.number}`;
  document.title = `PR #${pr.number} · ${pr.title} · QA Relay`;
  byId('head-sha').replaceChildren(typeof pr.headSha === 'string' ? commitSha(pr.headSha) : '미확인');
  for (const name of ['checks', 'history', 'handoff']) {
    const link = byId(name + '-nav');
    link.href = boardUrl(pr.number, name);
    link.classList.toggle('active', name === view);
    if (name === view) link.setAttribute('aria-current', 'page');
  }
  byId('page-status').hidden = true;
  byId('board').hidden = false;
}

function boardOverviewIds(board, number, allowOverview) {
  const overview = Object.hasOwn(board, 'historyEventIds');
  const validHistory = overview ? allowOverview && !Object.hasOwn(board, 'history') : Array.isArray(board.history);
  if (board.pr?.number !== number || !Array.isArray(board.checks) || !validHistory) {
    throw new Error('선택한 PR의 보드 응답을 확인할 수 없습니다.');
  }
  return overview ? overviewEventIds(board.historyEventIds) : undefined;
}

function showBoard(board, number, checksFirst = false) {
  const baseline = boardOverviewIds(board, number, checksFirst) ?? board;
  showTarget(board.pr);
  if (view === 'handoff') {
    loadReport(board.pr);
  } else {
    showReview(board.reviewState, board.reviewedAt);
    const panel = byId('view');
    if (view === 'history') renderHistory(panel, board, params);
    else renderChecks(panel, board.checks, filters, board.pr, changeCheckFilters);
  }
  rerunBaseline = baseline;
}

function changeCheckFilters(selected) {
  filters = selected;
  const url = boardUrl(displayedPr.number, 'checks', filters);
  history.replaceState(history.state, '', url);
  const refresh = byId('rerun-feedback').querySelector('a');
  if (refresh) refresh.href = url;
}

function showReview(state, reviewedAt) {
  byId('review-state').replaceChildren(reviewBadge(state));
  const time = byId('reviewed-at');
  if (reviewedAt) {
    time.dateTime = reviewedAt;
    time.textContent = formatUtc(reviewedAt);
  } else {
    time.removeAttribute('datetime');
    time.textContent = '미확인';
  }
}

async function loadReport(pr) {
  reportRequest?.abort();
  const request = new AbortController();
  reportRequest = request;
  const panel = byId('view');
  showReview();
  panel.replaceChildren(viewTitle('인수인계 보고서'), element('p', 'mt-3', '보고서를 불러오는 중입니다.'));
  try {
    const { report, reviewedAt, checks, board } = await readHandoff(pr, request.signal);
    if (request.signal.aborted) return;
    renderHandoff(panel, report, reviewedAt, checks, board?.checks);
    showReview(report.reviewState, reviewedAt);
    if (Array.isArray(board?.history)) rerunBaseline = board;
  } catch (error) {
    if (request.signal.aborted) return;
    const retry = element('button', 'btn btn-sm btn-outline-primary', '보고서 다시 조회');
    retry.addEventListener('click', () => loadReport(pr));
    const refresh = element('a', 'small ms-3', '보드 다시 조회');
    refresh.href = boardUrl(pr.number, 'handoff');
    panel.replaceChildren(viewTitle('인수인계 보고서'),
      element('p', 'my-3', '보고서 조회 실패 · ' + error.message), retry, refresh);
  } finally {
    if (reportRequest === request) reportRequest = undefined;
  }
}

async function rerunDemo() {
  const button = byId('rerun');
  if (rerunRequest || !displayedPr || button.disabled) return;
  const pr = displayedPr;
  const { number, headSha } = pr;
  if (!isCommitSha(headSha)) {
    requireBoardRefresh(number, '화면의 대상 SHA를 확인할 수 없어 재실행 요청을 보내지 않았습니다.');
    return;
  }
  const interrupted = reportRequest;
  interrupted?.abort();
  const request = { controller: new AbortController(), posted: false };
  const { signal } = request.controller;
  rerunRequest = request;
  button.setAttribute('aria-disabled', 'true');
  const status = byId('rerun-feedback');
  try {
    let baseline = rerunBaseline;
    const checkedAtClick = baseline === undefined;
    if (checkedAtClick) {
      status.textContent = '재실행 전 대상과 이력을 확인하는 중입니다.';
      const previous = await requestJson(`/api/prs/${number}?include=checks`, { signal });
      if (signal.aborted) return;
      if (previous.pr?.number !== number || !isCommitSha(previous.pr.headSha)) {
        throw new Error('조회한 보드의 PR 또는 대상 SHA를 확인할 수 없습니다.');
      }
      if (previous.pr.headSha !== headSha) {
        requireBoardRefresh(number, '대상 커밋이 변경되어 재실행 요청을 보내지 않았습니다.', interrupted);
        return;
      }
      baseline = boardOverviewIds(previous, number, true) ?? historyEventIds(previous);
    }
    status.textContent = '로컬 데모 재실행을 요청하는 중입니다.';
    request.posted = true;
    const next = await requestJson(`/api/demo/prs/${number}/rerun`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedHeadSha: headSha }), signal,
    });
    if (signal.aborted) return;
    const feedback = describeRerun(pr, next, baseline, checkedAtClick);
    showBoard(next, number);
    status.textContent = feedback;
  } catch (error) {
    if (signal.aborted) return;
    if (request.posted && error.status === 412) {
      requireBoardRefresh(number, '대상 커밋이 변경되어 이번 재실행이 적용되지 않았습니다.', interrupted);
    } else {
      const message = request.posted ? '재실행 결과 미확인 · ' : '재실행 요청을 보내지 않았습니다. ';
      showRerunRecovery(number, message + error.message);
      if (interrupted) loadReport(pr);
    }
  } finally {
    button.removeAttribute('aria-disabled');
    rerunRequest = undefined;
  }
}

function showRerunRecovery(number, message) {
  const refresh = element('a', 'ms-2', '현재 보드 다시 조회');
  refresh.href = boardUrl(number, view, filters);
  byId('rerun-feedback').replaceChildren(message + ' ', refresh);
  return refresh;
}

function requireBoardRefresh(number, message, interruptedReport) {
  byId('save-report')?.remove();
  const refresh = showRerunRecovery(number, message);
  const button = byId('rerun');
  if (document.activeElement === button) refresh.focus();
  button.disabled = true;
  if (interruptedReport) {
    byId('view').replaceChildren(viewTitle('인수인계 보고서'),
      element('p', 'mt-3', '현재 보드를 다시 열면 새 대상의 보고서를 볼 수 있습니다.'));
  }
}
