import { evidencePath, isCommitSha, isIdentifier, requestJson } from '../../api.mjs';
import { checkBadge, checkStates, commitSha, element, facts, formatUtc } from '../../presentation.mjs';
import { isReviewedAt } from '../../reviewed-at.mjs';

const evidenceKinds = new Map([['check_result', '개별 검사'], ['workflow_result', '상위 작업']]);
const evidenceIntegerFields = ['prNumber', 'attempt', 'sequence'];

function reviveEvidenceInteger(key, value, context) {
  if (!evidenceIntegerFields.includes(key)) return value;
  if (typeof value !== 'number') return null;
  const source = context?.source;
  if (!source) return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (/^[1-9]\d*$/.test(source)) return source;

  // 소수·지수 표기에서는 마지막 유효 숫자가 소수점 오른쪽에 남는지 원문에서 확인한다.
  const [coefficient, exponent = '0'] = source.toLowerCase().split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = whole + fraction;
  const decimalPoint = Math.max(0, whole.length + Number(exponent));
  if (whole.startsWith('-') || !/[1-9]/.test(digits) || /[1-9]/.test(digits.slice(decimalPoint))) return null;
  return Number.isSafeInteger(value) ? String(value) : source;
}

export function enableEvidenceDialog(dialog) {
  const body = dialog.querySelector('#evidence-body');
  const close = dialog.querySelector('.btn-close');
  let activeRequest;
  dialog.addEventListener('close', () => {
    // 앞 창의 close 이벤트가 전달될 때 다음 원본이 이미 열려 있을 수 있다.
    if (dialog.open) return;
    activeRequest?.abort();
    activeRequest = undefined;
  });
  document.addEventListener('click', event => {
    const link = event.target.closest('a[data-evidence-id]');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const id = link.dataset.evidenceId;
    const path = evidencePath(id);
    if (!path || link.getAttribute('href') !== path) return;
    event.preventDefault();
    openEvidence(id, path);
  });

  function openEvidence(id, path) {
    activeRequest?.abort();
    const status = element('p', 'mb-0');
    const retry = element('button', 'btn btn-sm btn-outline-primary mt-3', '원본 다시 조회');
    retry.type = 'button';
    retry.setAttribute('aria-label', `${id} 원본 다시 조회`);
    retry.addEventListener('click', () => {
      if (dialog.open && body.contains(retry) && !activeRequest) readEvidence();
    });
    if (dialog.open && body.contains(document.activeElement)) close.focus();
    body.replaceChildren(status);
    if (!dialog.open) dialog.showModal();
    readEvidence();

    async function readEvidence() {
      const request = new AbortController();
      activeRequest = request;
      status.textContent = '원본을 불러오는 중입니다.';
      retry.setAttribute('aria-disabled', 'true');
      retry.classList.add('disabled');
      try {
        const item = await requestJson(path, { signal: request.signal }, reviveEvidenceInteger);
        if (!dialog.open || activeRequest !== request) return;
        showResult(...evidenceDetails(item, id, path));
      } catch (error) {
        if (!dialog.open || activeRequest !== request) return;
        if (error.status !== 503) {
          const message = error.status === 500 ? '서버에서 원본을 확인하지 못했습니다. (HTTP 500)' : error.message;
          showResult(element('p', 'mb-0', `${id} · ${message}`));
          return;
        }
        status.textContent = `${id} · 원본을 일시적으로 읽을 수 없습니다. (HTTP 503)`;
        retry.removeAttribute('aria-disabled');
        retry.classList.remove('disabled');
        if (!body.contains(retry)) body.append(retry);
      } finally {
        if (activeRequest === request) activeRequest = undefined;
      }
    }

    function showResult(...content) {
      if (document.activeElement === retry) close.focus();
      body.replaceChildren(...content);
    }
  }
}

function evidenceDetails(item, id, path) {
  if (item.id !== id) throw new Error('요청한 증빙 ID와 원본이 다릅니다.');
  if (!isCommitSha(item.headSha) || !isIdentifier(item.checkId) || !isReviewedAt(item.observedAt) ||
      !evidenceIntegerFields.every(key => typeof item[key] === 'string') ||
      !evidenceKinds.has(item.kind) || !checkStates.has(item.status) ||
      ![true, false, null].includes(item.executed) || typeof item.message !== 'string') {
    throw new Error('원본 응답의 형식을 확인할 수 없습니다.');
  }
  const execution = item.executed === true ? '실행함' : item.executed === false ? '실행하지 않음' : '미확인';
  const raw = element('a', 'btn btn-sm btn-outline-secondary mt-3', '원본 JSON 열기');
  raw.href = path;
  return [
    element('p', 'font-monospace fw-semibold', id),
    facts([['검사', item.checkId], ['원본 종류', evidenceKinds.get(item.kind)],
      ['PR', `#${item.prNumber}`], ['SHA', commitSha(item.headSha)],
      ['시도 · 순번', `${item.attempt}차 · 순번 ${item.sequence}`], ['관찰 결과', checkBadge(item.status)],
      ['실제 실행', execution], ['관찰 시각', formatUtc(item.observedAt)]]),
    element('h3', 'h6 border-top pt-3 mt-3', '원본 메시지'),
    element('p', 'evidence-message mb-0', item.message), raw];
}
