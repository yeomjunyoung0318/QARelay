import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';

export async function focusedToggle(page, selector, name, expanded) {
  const { root } = await page.send('DOM.getDocument');
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  const { nodes: [control] } = await page.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  assert.equal(control.role.value, 'button');
  assert.equal(control.name.value, name);
  assert.equal(control.properties.find(p => p.name === 'expanded')?.value.value, expanded);
  assert.ok(await page.evaluate(s => {
    const button = document.querySelector(s);
    return document.activeElement === button &&
      document.getElementById(button.getAttribute('aria-controls')) === button.closest('details').querySelector('ol');
  }, selector));
  return control.backendDOMNodeId;
}

function setAttemptEvents(board, resources, count) {
  const first = board.history[0];
  const original = resources.get('/api/evidence/' + first.evidenceId);
  board.history = Array.from({ length: count }, (_, index) => {
    const sequence = index + 1, last = sequence === count;
    const id = 'ev-46-sequence-' + sequence;
    const result = { sequence, status: last ? 'passed' : 'pending',
      observedAt: new Date(Date.UTC(2026, 0, 12, 9, 0, sequence)).toISOString() };
    resources.set('/api/evidence/' + id, { ...original, ...result, id,
      kind: last ? 'workflow_result' : 'check_result', executed: last ? true : null });
    return { ...first, ...result, eventId: 'event-46-sequence-' + sequence, evidenceId: id };
  });
  for (const [name, scope] of [['old-attempt', { attempt: 1 }], ['old-sha', { headSha: '7'.repeat(40) }]]) {
    const id = 'ev-46-' + name;
    resources.set('/api/evidence/' + id, { ...original, ...scope, id });
    board.history.push({ ...first, ...scope, evidenceId: id, eventId: 'event-46-' + name });
  }
}

function submittedState() {
  const group = document.querySelector('#view details[open]');
  const root = document.documentElement;
  return {
    rows: [...group.querySelectorAll('li')].map(row => [row.querySelector('strong').innerText, row.querySelector('a').dataset.evidenceId]),
    total: group.querySelector('summary span').innerText, buttons: group.querySelectorAll('button').length,
    address: location.pathname + location.search + location.hash, visits: history.length, review: document.querySelector('#review-state').innerText,
    width: innerWidth, overflow: root.scrollWidth - root.clientWidth, height: root.scrollHeight,
  };
}

export async function testSubmittedHistoryPreview(t, { page, openSubmittedReport, resources, requests, submittedLink,
  normalRequests, checksRequests, historyRequests }) {
  for (const count of [5, 6, 7, 120]) {
    await t.test(`결제 2차 제출 ${count}건의 최신 순번, 전체 수와 원본 조회`, async () => {
      const fromChecks = count === 6;
      const width = fromChecks ? 320 : 390;
      await page.viewport(width, 844);
      const board = await openSubmittedReport('not_check_result');
      setAttemptEvents(board, resources, count);
      if (fromChecks) {
        await page.click('#checks-nav');
        await page.waitFor(() => document.querySelector('#view-title')?.innerText === '대상 커밋의 검사');
      }
      const navigation = [...normalRequests, ...(fromChecks ? checksRequests : []), ...historyRequests];
      await page.tabTo(submittedLink);
      await page.key('Enter');
      await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
      const initial = await page.evaluate(submittedState);
      const ordered = Array.from({ length: count }, (_, index) => {
        const sequence = count - index;
        return ['2차 · 순번 ' + sequence, 'ev-46-sequence-' + sequence];
      });
      assert.deepEqual(initial.rows, ordered.slice(0, 5));
      assert.deepEqual([initial.total, initial.buttons, initial.width, initial.overflow, initial.review],
        ['이벤트 ' + count + '건', count > 5 ? 1 : 0, width, 0, '검토 보류']);
      assert.equal(initial.address, '/?pr=46&view=history&headSha=' + board.pr.headSha + '&checkId=checkout-flow&attempt=2');
      assert.deepEqual(requests, navigation);

      if (count > 5) {
        const toggle = '#view details button';
        const prefix = 'checkout-flow · 2차 검사 기록 ';
        const more = prefix + '나머지 ' + (count - 5) + '건 펼치기';
        const capture = process.env.QA_SUBMITTED_HISTORY_CAPTURE_DIR;
        if (count === 120 && capture) {
          await mkdir(capture, { recursive: true });
          await page.evaluate(() => document.querySelector('#history-nav').scrollIntoView({ behavior: 'instant' }));
          await page.capture(join(capture, 'submitted-preview-390.png'));
        }
        assert.equal(await page.tabTo(toggle), 1);
        const buttonId = await focusedToggle(page, toggle, more, false);
        await page.key('Space');
        assert.equal(await focusedToggle(page, toggle, prefix + '처음 5건으로 줄이기', true), buttonId);
        const expanded = await page.evaluate(submittedState);
        assert.deepEqual(expanded, { ...initial, rows: ordered, height: expanded.height });
        assert.ok(expanded.height > initial.height);
        // Chrome의 네이티브 버튼을 Enter로 활성화할 때는 문자 입력까지 전달한다.
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
        await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' });
        await page.send('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
        assert.equal(await focusedToggle(page, toggle, more, false), buttonId);
        assert.deepEqual(await page.evaluate(submittedState), initial);
        await page.key('Space');
        assert.deepEqual((await page.evaluate(submittedState)).rows, ordered);
        if (count === 120) t.diagnostic(`390px 제출 120건 · 최초 5행 ${initial.height}px · 전체 120행 ${expanded.height}px · 줄인 뒤 5행`);
      }

      assert.deepEqual(requests, navigation);
      const first = '#view a[data-evidence-id="ev-46-sequence-1"]';
      if (count === 120) await page.click(first);
      else { await page.tabTo(first); await page.key('Enter'); }
      const source = await sourceDialog(page);
      assert.deepEqual([source.id, source.facts.PR, source.facts.SHA, source.facts['시도 · 순번']],
        ['ev-46-sequence-1', '#46', board.pr.headSha, '2차 · 순번 1']);
      await page.key('Escape');
      await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), first);
      assert.deepEqual(requests, [...navigation, 'GET /api/evidence/ev-46-sequence-1']);
    });
  }
}
