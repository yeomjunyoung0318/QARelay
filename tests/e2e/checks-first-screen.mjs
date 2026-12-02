import assert from 'node:assert/strict';
import { join } from 'node:path';
import { boardPath, oldSource, rerunPath, targetSha } from './board-transfer-observer.mjs';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { loadJson } from './local-product.mjs';

const expectedChecks = ['통과', '통과', '실패', '건너뜀'];
const reviewedAt = '2026-01-12T11:00:00Z';

async function openChecks(stack, page, network, number, record) {
  const marker = network.items.length;
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + number });
  const view = await page.waitFor(pr => {
    const rows = [...document.querySelectorAll('#view tbody tr')];
    if (document.querySelector('#pr-number')?.textContent !== 'PR #' + pr || rows.length !== 4) return false;
    return { sha: document.querySelector('#head-sha').textContent, checkedAt: document.querySelector('#reviewed-at').dateTime,
      review: document.querySelector('#review-state').innerText, checks: rows.map(row => row.querySelector('.badge').innerText) };
  }, number);
  assert.deepEqual(view, { sha: targetSha, checkedAt: reviewedAt, review: '검토 가능', checks: expectedChecks });
  const items = network.items.slice(marker);
  const expectedPath = '/api/prs/' + number + (record.variant === 'before' ? '' : '?include=checks');
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['GET', '/api/prs'], ['GET', expectedPath]]);
  const [list, board] = await Promise.all(items.map(item => network.body(item)));
  const value = board.value;
  const compact = record.variant === 'after';
  assert.equal(Object.hasOwn(value, 'history'), !compact);
  assert.equal(Object.hasOwn(value, 'historyEventIds'), compact);
  const ids = compact ? value.historyEventIds : value.history.map(event => event.eventId);
  assert.equal(ids.length, number === 48 ? 2052 : 4);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([value.pr.number, value.pr.headSha, value.reviewedAt, value.reviewState],
    [number, targetSha, reviewedAt, 'reviewable']);
  assert.deepEqual(value.checks.map(row => row.status), ['passed', 'passed', 'failed', 'skipped']);
  if (compact && number === 48) assert.ok(board.bytes.length <= 48885, 'PR 48의 첫 검사 응답 바이트 상한');
  record['pr' + number] = { view, list: list.summary, board: board.summary, eventIds: ids.length };
  return ids;
}

export async function measureChecksFirst(stack, page, network, record) {
  await openChecks(stack, page, network, 49, record);
  const ids = await openChecks(stack, page, network, 48, record);
  const event = { schemaVersion: 1, eventId: 're39-previous-sha-after-open', prNumber: 48,
    headSha: '1'.padStart(40, '0'), checkId: 'suite-0', attempt: 2, sequence: 1,
    observedAt: '2026-01-12T12:00:00Z', status: 'pending', evidenceId: null };
  // 다른 수집기의 관찰은 화면을 연 뒤에 온다. 브라우저의 재실행은 빈 데모 묶음이다.
  const receipt = await stack.request('/api/events', 'EventReceipt', { service: 'backend', method: 'POST', body: event, status: 201 });
  assert.deepEqual(receipt, { schemaVersion: 1, eventId: event.eventId, result: 'accepted' });
  const marker = network.items.length;
  await page.click('#rerun');
  const feedback = await page.waitFor(() => {
    if (document.querySelector('#rerun').getAttribute('aria-disabled') === 'true') return false;
    return document.querySelector('#rerun-feedback').innerText.trim();
  });
  assert.equal(feedback, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 2,053건입니다.');
  const items = network.items.slice(marker);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['POST', rerunPath]]);
  assert.deepEqual(JSON.parse(items[0].info.requestBody), { expectedHeadSha: targetSha });
  const response = await network.body(items[0]);
  assert.deepEqual(response.value.history.map(row => row.eventId), [...ids, event.eventId]);
  assert.deepEqual(response.value.history.at(-1), event);
  assert.deepEqual([response.value.reviewState, response.value.reviewedAt], ['reviewable', reviewedAt]);
  record.rerun = { externalEvent: event, externalReceipt: receipt, request: items[0].info.requestBody, feedback, response: response.summary };

  const historyStart = network.items.length;
  await page.click('#history-nav');
  const selector = '#view details a[data-evidence-id="' + oldSource + '"]';
  await page.waitFor(css => document.querySelector(css)?.getClientRects().length > 0, selector);
  const historyRequests = network.items.slice(historyStart);
  assert.deepEqual(historyRequests.map(({ info }) => [info.method, info.path]), [['GET', '/api/prs'], ['GET', boardPath]]);
  const history = await network.body(historyRequests[1]);
  assert.deepEqual(history.value.history, response.value.history);
  const sourceStart = network.items.length;
  await page.click(selector);
  const original = await sourceDialog(page);
  assert.deepEqual([original.id, original.facts.PR, original.facts.SHA], [oldSource, '#48', event.headSha]);
  const sourceRequests = network.items.slice(sourceStart);
  assert.deepEqual(sourceRequests.map(({ info }) => [info.method, info.path]), [['GET', '/api/evidence/' + oldSource]]);
  const source = await network.body(sourceRequests[0]);
  assert.deepEqual(source.value, await loadJson(join(stack.evidence, oldSource + '.json')));
  assert.deepEqual([source.value.id, source.value.prNumber, source.value.headSha], [original.id, 48, original.facts.SHA]);
  record.history = { response: history.summary, previousSource: original.id, sha: original.facts.SHA,
    sourceBytes: source.bytes.length, original: { path: source.summary.path, value: source.value } };
}
