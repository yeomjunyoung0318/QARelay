import assert from 'node:assert/strict';
import { boardPath } from './pr-target-state.mjs';
import { observeRerunPosts } from './pr-rerun-requests.mjs';
import { boardEventIds } from './rerun-response-contract.mjs';

const snapshot = board => ({ sha: board.pr.headSha, review: board.reviewState, reviewedAt: board.reviewedAt,
  history: boardEventIds(board, Object.hasOwn(board, 'historyEventIds') ? 'CheckOverview' : 'Board'), checks: board.checks });

export const displayedTab = () => ({
  sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
  feedback: document.querySelector('#rerun-feedback').innerText, retry: document.querySelector('#rerun-feedback a')?.href ?? null,
});

export async function measureStaleRerun(page, stack, shaA, expectedRerun) {
  await page.send('Page.bringToFront');
  const before = await stack.request(boardPath, 'Board');
  assert.equal(before.pr.headSha, expectedRerun.event.headSha);
  assert.equal(before.reviewState, 'reviewable');
  const oldTab = await page.evaluate(displayedTab);
  assert.equal(oldTab.sha, shaA);
  assert.equal(oldTab.feedback, '');
  const trace = await observeRerunPosts(page, stack.origin.frontend);
  try {
    await page.click('#rerun');
    await page.waitFor(() => !document.querySelector('#rerun').hasAttribute('aria-disabled')
      && document.querySelector('#rerun-feedback').innerText.trim().length > 0);
    const afterTab = await page.evaluate(displayedTab);
    const posts = (await trace.read()).map(({ method, address, body, status, response, readError, networkError }) => {
      assert.ok(response, readError ?? networkError ?? '재실행 응답 본문 없음');
      return { method, address, body, status, response: response.pr ? snapshot(response) : response };
    });
    const after = await stack.request(boardPath, 'Board');
    const oldIds = new Set(before.history.map(event => event.eventId));
    const added = after.history.filter(event => !oldIds.has(event.eventId));
    const configuredEventApplied = added.some(event => event.eventId === expectedRerun.event.eventId);
    let original;
    if (configuredEventApplied) {
      assert.deepEqual(added.find(e => e.eventId === expectedRerun.event.eventId), expectedRerun.event);
      original = await stack.request('/api/evidence/' + expectedRerun.source.id, 'Evidence');
      assert.deepEqual(original, expectedRerun.source);
    }
    return { oldTab, afterTab, postCount: posts.length, posts, before: snapshot(before),
      after: snapshot(after), added, configuredEventApplied, original };
  } finally {
    await trace.close();
  }
}
