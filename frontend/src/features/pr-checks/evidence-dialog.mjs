import { evidencePath, requestJson } from '../../api.mjs';
import { checkBadge, commitSha, element, facts, formatUtc } from '../../presentation.mjs';

export function enableEvidenceDialog(dialog) {
  const body = dialog.querySelector('#evidence-body');
  let activeRequest;
  dialog.addEventListener('close', () => {
    // 앞 창의 close 이벤트가 전달될 때 다음 원본이 이미 열려 있을 수 있다.
    if (dialog.open) return;
    activeRequest?.abort();
    activeRequest = undefined;
  });
  document.addEventListener('click', async event => {
    const link = event.target.closest('a[data-evidence-id]');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const id = link.dataset.evidenceId;
    const path = evidencePath(id);
    if (!path || link.getAttribute('href') !== path) return;
    event.preventDefault();
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    body.replaceChildren('원본을 불러오는 중입니다.');
    dialog.showModal();
    try {
      const item = await requestJson(path, { signal: request.signal });
      if (!dialog.open || activeRequest !== request) return;
      if (item.id !== id) throw new Error('요청한 증빙 ID와 원본이 다릅니다.');
      const execution = item.executed === true ? '실행함' : item.executed === false ? '실행하지 않음' : '미확인';
      const raw = element('a', 'btn btn-sm btn-outline-secondary mt-3', '원본 JSON 열기');
      raw.href = path;
      body.replaceChildren(
        element('p', 'font-monospace fw-semibold', id),
        facts([['검사', item.checkId], ['원본 종류', { check_result: '개별 검사', workflow_result: '상위 작업' }[item.kind] ?? '미확인'],
          ['PR', `#${item.prNumber}`], ['SHA', commitSha(item.headSha)],
          ['시도 · 순번', `${item.attempt}차 · 순번 ${item.sequence}`], ['관찰 결과', checkBadge(item.status)],
          ['실제 실행', execution], ['관찰 시각', formatUtc(item.observedAt)]]),
        element('h3', 'h6 border-top pt-3 mt-3', '원본 메시지'),
        element('p', 'evidence-message mb-0', item.message), raw);
    } catch (error) {
      if (dialog.open && activeRequest === request) {
        body.replaceChildren(element('p', 'mb-0', `${id} · ${error.message}`));
      }
    } finally {
      if (activeRequest === request) activeRequest = undefined;
    }
  });
}
