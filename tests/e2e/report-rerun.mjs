import assert from 'node:assert/strict';
import { observeApi, reportScreen } from './ci-handoff-screen.mjs';
import { observeBrowserRequests } from './board-transfer-observer.mjs';
import { observeRerunPosts } from './pr-rerun-requests.mjs';
import { displayedTab } from './pr-target-stale-tab.mjs';
import { boardPath, openSource, publish } from './pr-target-state.mjs';
import { submitDemoRerun } from './rerun-control.mjs';
import { checkRerunBody, matchFullBoard, rerunRequest } from './rerun-response-contract.mjs';

export async function verifyReportRerun({ step, page, stack, prA, prB, cases, output, contract }) {
  let before, api, posts, network, readPath, readShape;
  const qualifiedRead = boardPath + '?include=checks';
  const detailPath = boardPath + '/handoff?include=checks';
  const routePairs = items => items.map(({ info }) => [info.method, info.path]);
  try {
    await step('preparation', 'b-ready-while-a-report-is-open', async () => {
      const receipts = [];
      for (const pair of [cases.bFirst, cases.lateA, cases.bSecond]) receipts.push(await publish(stack, pair));
      before = await stack.request(boardPath, 'Board');
      assert.deepEqual([before.pr, before.history.length, before.reviewState], [prB, 4, 'reviewable']);
      const shown = await reportScreen(page);
      assert.equal(shown.facts['결과 기준 SHA'], prA.headSha);
      api = await observeApi(page, stack.origin.frontend);
      network = await observeBrowserRequests(page, stack.origin.frontend, true, output);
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
      assert.deepEqual(observedPosts, []);
      readPath = network.items[0]?.info.path;
      if (contract.mode === undefined) assert.ok(readPath === boardPath || (contract.frontendChecks && readPath === qualifiedRead));
      else assert.equal(readPath, qualifiedRead, 'RE-54 보고서의 첫 재실행 기준 GET');
      readShape = readPath === qualifiedRead && contract.backendChecks ? 'CheckOverview' : 'Board';
      assert.deepEqual(routePairs(network.items), [['GET', readPath]]);
      const observed = await network.body(network.items[0]);
      matchFullBoard(observed.value, before, readShape);
      assert.deepEqual(await stack.request(boardPath, 'Board'), before);
      return { feedback, boardGets: 1, posts: 0, history: before.history.length, currentReview: before.reviewState,
        preflight: observed.summary };
    });
    await step('product', 'read-b-report-before-explicit-rerun', async () => {
      const start = network.items.length;
      await page.click('#rerun-feedback a');
      await page.waitFor(sha => document.querySelector('#head-sha')?.textContent === sha, prB.headSha);
      const shown = await reportScreen(page);
      const { value } = await api(boardPath + '/handoff');
      assert.equal(shown.facts['결과 기준 SHA'], prB.headSha);
      assert.deepEqual([value.report.headSha, value.report.reviewState, shown.reviewedAt],
        [prB.headSha, 'reviewable', cases.bSecond.event.observedAt]);
      assert.deepEqual(shown.sources.map(source => source.id), [cases.bFirst.source.id, cases.bSecond.source.id]);
      assert.deepEqual(routePairs(network.items.slice(start)), [['GET', '/api/prs'], ['GET', detailPath]]);
      assert.deepEqual(await posts.read(), []);
      return { sha: prB.headSha, reviewedAt: shown.reviewedAt, boardGetsDuringNavigation: 0, posts: 0 };
    });
    await step('product', 'explicit-b-report-rerun', async () => {
      const start = network.items.length;
      const legacy = contract.frontendConditional && !contract.backendConditional;
      const feedback = await submitDemoRerun(page, { allowRetryLink: legacy });
      const requests = await posts.read();
      assert.equal(requests.length, 1);
      const [post] = requests;
      const observedUrl = new URL(post.address);
      const expected = rerunRequest(50, contract, observedUrl.pathname + observedUrl.search);
      assert.equal(post.address, stack.origin.frontend + expected.path);
      checkRerunBody(post.body, prB.headSha, contract);
      assert.equal(post.status, legacy ? 400 : 200);
      const after = await stack.request(boardPath, 'Board');
      let bodies;
      const expectedRequests = [['GET', readPath], ['POST', expected.path]];
      if (legacy) {
        assert.deepEqual(routePairs(network.items.slice(start)), expectedRequests);
        assert.deepEqual(after, before);
        assert.match(feedback.message, /400/);
      } else {
        matchFullBoard(post.response, after, expected.shape);
        assert.deepEqual(after.history, [...before.history, cases.bRerun.event]);
        assert.deepEqual([after.reviewState, after.reviewedAt], ['on_hold', cases.bRerun.event.observedAt]);
        assert.match(feedback.message, /직전|요청 전|실행 전/);
        assert.match(feedback.message, /1건/);
        assert.match(feedback.message, /5건/);
        const source = cases.bRerun.source;
        const selector = '#view tbody a[data-evidence-id="' + source.id + '"]';
        await page.waitFor(css => document.querySelector(css)?.getClientRects().length, selector);
        const items = network.items.slice(start);
        assert.deepEqual(routePairs(items), [...expectedRequests, ['GET', detailPath]]);
        const [preflight, rerun, refreshed] = await Promise.all(items.map(item => network.body(item)));
        matchFullBoard(preflight.value, before, readShape);
        assert.deepEqual(rerun.value, post.response);
        assert.deepEqual(refreshed.value.checks, after.checks);
        assert.deepEqual([refreshed.value.report.headSha, refreshed.value.report.reviewState], [prB.headSha, after.reviewState]);
        bodies = [preflight, rerun, refreshed].map(body => body.summary);
        await openSource(page, api, selector, source);
      }
      return { feedback, boardGetsDuringClick: 1, posts: requests.length, status: post.status,
        expectedHeadSha: prB.headSha, history: after.history.length, currentReview: after.reviewState,
        checkedOriginal: legacy ? null : cases.bRerun.source.id, responses: bodies,
        postShape: legacy ? 'Error' : expected.shape, newEventIds: after.history.slice(before.history.length).map(event => event.eventId) };
    });
  } finally {
    await posts?.close();
  }
}
