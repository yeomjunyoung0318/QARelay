import assert from 'node:assert/strict';
import { observeApi, reportScreen } from './ci-handoff-screen.mjs';
import { observeRerunPosts } from './pr-rerun-requests.mjs';
import { displayedTab } from './pr-target-stale-tab.mjs';
import { boardPath, openSource, publish } from './pr-target-state.mjs';
import { submitDemoRerun } from './rerun-control.mjs';

export async function verifyReportRerun({ step, page, stack, prA, prB, cases, legacy }) {
  let before, api, posts;
  const reads = [];
  const boardRead = ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.origin === stack.origin.frontend && url.pathname === boardPath) {
      reads.push(url.pathname + url.search);
    }
  };
  try {
    await step('preparation', 'b-ready-while-a-report-is-open', async () => {
      const receipts = [];
      for (const pair of [cases.bFirst, cases.lateA, cases.bSecond]) receipts.push(await publish(stack, pair));
      before = await stack.request(boardPath, 'Board');
      assert.deepEqual([before.pr, before.history.length, before.reviewState], [prB, 4, 'reviewable']);
      const shown = await reportScreen(page);
      assert.equal(shown.facts['결과 기준 SHA'], prA.headSha);
      api = await observeApi(page, stack.origin.frontend);
      page.events.on('Network.requestWillBeSent', boardRead);
      posts = await observeRerunPosts(page, stack.origin.frontend);
      return { receipts, displayedSha: prA.headSha, currentSha: prB.headSha, history: before.history.length };
    });
    await step('product', 'check-a-report-target-before-post', async () => {
      const feedback = await submitDemoRerun(page, { allowRetryLink: true });
      const shown = await page.evaluate(displayedTab);
      assert.equal(feedback.retry, true);
      assert.match(feedback.message, /커밋|대상|SHA/);
      assert.equal(shown.sha, prA.headSha);
      assert.equal(shown.retry, stack.origin.frontend + '/?pr=50&view=handoff');
      const observedPosts = await posts.read();
      assert.deepEqual({ boardGets: reads.length, postStatuses: observedPosts.map(request => request.status) },
        { boardGets: 1, postStatuses: [] });
      const observed = await api(boardPath);
      assert.ok([boardPath, boardPath + '?include=checks'].includes(reads[0]));
      if (Object.hasOwn(observed.value, 'historyEventIds')) {
        assert.equal(reads[0], boardPath + '?include=checks');
        const { history, ...current } = before;
        assert.deepEqual(observed.value, { ...current, historyEventIds: history.map(event => event.eventId) });
      } else {
        assert.deepEqual(observed.value, before);
      }
      assert.deepEqual(await stack.request(boardPath, 'Board'), before);
      return { feedback, boardGets: reads.length, posts: 0, history: before.history.length, currentReview: before.reviewState };
    });
    await step('product', 'read-b-report-before-explicit-rerun', async () => {
      await page.click('#rerun-feedback a');
      await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha, prB.headSha);
      const shown = await reportScreen(page);
      const { value } = await api(boardPath + '/handoff');
      assert.equal(shown.facts['결과 기준 SHA'], prB.headSha);
      assert.deepEqual([value.report.headSha, value.report.reviewState, shown.reviewedAt],
        [prB.headSha, 'reviewable', cases.bSecond.event.observedAt]);
      assert.deepEqual(shown.sources.map(source => source.id), [cases.bFirst.source.id, cases.bSecond.source.id]);
      assert.equal(reads.length, 1);
      assert.deepEqual(await posts.read(), []);
      return { sha: prB.headSha, reviewedAt: shown.reviewedAt, boardGetsDuringNavigation: 0, posts: 0 };
    });
    await step('product', 'explicit-b-report-rerun', async () => {
      const feedback = await submitDemoRerun(page, { allowRetryLink: legacy });
      const requests = await posts.read();
      assert.equal(requests.length, 1);
      const [post] = requests;
      assert.deepEqual(JSON.parse(post.body), { expectedHeadSha: prB.headSha });
      assert.equal(post.status, legacy ? 400 : 200);
      assert.equal(reads.length, 2);
      assert.equal(reads[1], reads[0]);
      const after = await stack.request(boardPath, 'Board');
      if (legacy) {
        assert.deepEqual(after, before);
        assert.match(feedback.message, /400/);
      } else {
        assert.deepEqual(post.response, after);
        assert.deepEqual(after.history, [...before.history, cases.bRerun.event]);
        assert.deepEqual([after.reviewState, after.reviewedAt], ['on_hold', cases.bRerun.event.observedAt]);
        assert.match(feedback.message, /직전|요청 전|실행 전/);
        assert.match(feedback.message, /1건/);
        assert.match(feedback.message, /5건/);
        const source = cases.bRerun.source;
        const selector = '#view tbody a[data-evidence-id="' + source.id + '"]';
        await page.waitFor(css => document.querySelector(css)?.getClientRects().length, selector);
        await openSource(page, api, selector, source);
      }
      return { feedback, boardGetsDuringClick: 1, posts: requests.length, status: post.status,
        expectedHeadSha: prB.headSha, history: after.history.length, currentReview: after.reviewState,
        checkedOriginal: legacy ? null : cases.bRerun.source.id };
    });
  } finally {
    page?.events.off('Network.requestWillBeSent', boardRead);
    await posts?.close();
  }
}
