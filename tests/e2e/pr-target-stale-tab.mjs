import assert from 'node:assert/strict';
import { boardPath } from './pr-target-state.mjs';

const snapshot = board => ({ sha: board.pr.headSha, review: board.reviewState, reviewedAt: board.reviewedAt,
  history: board.history.map(event => event.eventId), checks: board.checks });

export async function measureStaleRerun(page, stack, shaA, expectedRerun) {
  await page.send('Page.bringToFront');
  const before = await stack.request(boardPath, 'Board');
  assert.equal(before.pr.headSha, expectedRerun.event.headSha);
  assert.equal(before.reviewState, 'reviewable');
  const displayed = () => ({
    sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
    feedback: document.querySelector('#rerun-feedback').innerText, retry: document.querySelector('#rerun-feedback a')?.href ?? null,
  });
  const oldTab = await page.evaluate(displayed);
  assert.equal(oldTab.sha, shaA);
  assert.equal(oldTab.feedback, '');
  const posts = new Map();
  const url = stack.origin.frontend + '/api/demo/prs/50/rerun';
  await page.send('Network.enable');
  const onRequest = ({ requestId, request }) => {
    if (request.method === 'POST' && request.url === url) {
      posts.set(requestId, { method: request.method, address: request.url, body: request.postData ?? null });
    }
  };
  const onResponse = ({ requestId, response }) => {
    if (posts.has(requestId)) posts.get(requestId).status = response.status;
  };
  page.events.on('Network.requestWillBeSent', onRequest);
  page.events.on('Network.responseReceived', onResponse);
  try {
    await page.click('#rerun');
    await page.waitFor(() => !document.querySelector('#rerun').hasAttribute('aria-disabled')
      && document.querySelector('#rerun-feedback').innerText.trim().length > 0);
    const afterTab = await page.evaluate(displayed);
    for (const [id, post] of posts) {
      const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId: id });
      const received = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
      post.response = received.pr ? snapshot(received) : received;
    }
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
    return { oldTab, afterTab, postCount: posts.size, posts: [...posts.values()], before: snapshot(before),
      after: snapshot(after), added, configuredEventApplied, original };
  } finally {
    page.events.off('Network.requestWillBeSent', onRequest);
    page.events.off('Network.responseReceived', onResponse);
  }
}
