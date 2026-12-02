import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { observeApi, visibleOriginal } from './ci-handoff-screen.mjs';
import { observeRerunPosts } from './pr-rerun-requests.mjs';
import { displayedTab } from './pr-target-stale-tab.mjs';
import { boardPath, openSource, publish, save } from './pr-target-state.mjs';
import { submitDemoRerun } from './rerun-control.mjs';
import { checkRerunBody, matchFullBoard, rerunRequest } from './rerun-response-contract.mjs';

const idleMs = 1000;

async function readB(stack, cases) {
  const board = await stack.request(boardPath, 'Board');
  const originals = [];
  for (const { source } of [cases.bFirst, cases.bSecond, cases.bRerun]) {
    const bytes = await readFile(join(stack.evidence, source.id + '.json'));
    const url = '/api/evidence/' + source.id;
    const response = await stack.request(url, 'Evidence');
    assert.deepEqual(response, JSON.parse(bytes));
    assert.deepEqual(response, source);
    originals.push({ url, sha256: createHash('sha256').update(bytes).digest('hex'), response });
  }
  return { board, originals };
}

function checkB(board, pr, cases, reran) {
  const unit = reran ? cases.bRerun : cases.bSecond;
  const expected = [cases.a, cases.bFirst, cases.lateA, cases.bSecond];
  if (reran) expected.push(cases.bRerun);
  assert.deepEqual(board.pr, pr);
  assert.deepEqual(board.history, expected.map(pair => pair.event));
  assert.equal(board.reviewedAt, unit.event.observedAt);
  assert.equal(board.reviewState, reran ? 'on_hold' : 'reviewable');
  assert.deepEqual(board.checks, [cases.bFirst, unit].map(({ source }) => ({
    checkId: source.checkId, required: true, status: source.status, reason: 'observed', attempt: source.attempt,
    evidenceId: source.id, sourceUrl: '/api/evidence/' + source.id,
  })));
}

function checkPost(post, origin, sha, status, contract) {
  const url = new URL(post.address);
  const expected = rerunRequest(50, contract, url.pathname + url.search);
  for (const field of ['networkError', 'readError', 'continueError']) assert.equal(post[field], undefined, post[field]);
  assert.deepEqual([post.method, post.address, post.status], ['POST', origin + expected.path, status]);
  if (contract.frontendConditional) assert.match(post.contentType ?? '', /^application\/json\b/i);
  checkRerunBody(post.body, sha, contract);
  assert.match(post.responseType ?? '', /^application\/json\b/i);
  if (status !== 200) {
    assert.deepEqual(Object.keys(post.response).sort(), ['error', 'schemaVersion']);
    assert.equal(post.response.schemaVersion, 1);
    assert.equal(typeof post.response.error, 'string');
    assert.ok(post.response.error.length > 0);
  }
  return expected;
}

async function currentBoardScreen(page, sha, sourceId, review, time) {
  return page.waitFor((head, id, state, at) => {
    if (!document.querySelector('#view a[data-evidence-id="' + id + '"]') ||
        document.querySelector('#head-sha')?.textContent !== head ||
        document.querySelector('#review-state')?.innerText !== state ||
        document.querySelector('#reviewed-at')?.dateTime !== at) return false;
    return { url: location.href, pr: document.querySelector('#pr-number').innerText, sha: head, review: state,
      reviewedAt: at, sources: [...document.querySelectorAll('#view tbody a')].map(a => a.dataset.evidenceId) };
  }, sha, sourceId, review, time);
}

export async function verifyRerunGuard({ step, page, stack, prA, prB, cases, output, contract, record }) {
  const requests = { frontendSha: record.productSha, backendSha: record.backendSha, idleAfterFeedbackMs: idleMs, checkpoints: [] };
  const legacy = contract?.frontendConditional && !contract.backendConditional;
  let before, trace, api;
  async function checkpoint(name) {
    requests.posts = await trace.read();
    requests.checkpoints.push({ name, ms: trace.elapsed(), postCount: requests.posts.length });
    return requests.posts;
  }
  try {
    await step('preparation', 'b-ready-with-four-events', async () => {
      const receipts = [];
      for (const pair of [cases.bFirst, cases.lateA, cases.bSecond]) receipts.push(await publish(stack, pair));
      before = await readB(stack, cases);
      checkB(before.board, prB, cases, false);
      await page.send('Page.bringToFront');
      api = await observeApi(page, stack.origin.frontend);
      trace = await observeRerunPosts(page, stack.origin.frontend);
      return { receipts, ...before };
    });
    await step('product', legacy ? 'legacy-400-without-retry' : 'stale-a-412-without-rerun', async () => {
      const oldTab = await page.evaluate(displayedTab);
      assert.deepEqual([oldTab.sha, oldTab.review, oldTab.feedback], [prA.headSha, '검토 가능', '']);
      const feedback = await submitDemoRerun(page, { allowRetryLink: true });
      const afterTab = await page.evaluate(displayedTab);
      const status = legacy ? 400 : 412;
      await page.capture(join(output, 'windows-pr50-a-' + status + '.png'));
      await pause(idleMs);
      const after = await readB(stack, cases);
      const posts = await checkpoint('after-a-feedback-and-board-read');
      assert.equal(posts.length, 1);
      checkPost(posts[0], stack.origin.frontend, prA.headSha, status, contract);
      assert.deepEqual(after, before);
      if (!legacy) {
        assert.match(feedback.message, /대상|커밋|SHA/i);
        assert.match(feedback.message, /바뀌|바뀐|변경|달라|다른|다르|다릅/);
        assert.match(feedback.message, /(?:재실행|다시 실행)[^.!?]{0,24}(?:(?:하지|되지)(?:는|도)?\s*않|취소|거절|중단|생략)/);
        assert.doesNotMatch(feedback.message, /재실행 결과 미확인/);
        assert.equal(afterTab.retry, stack.origin.frontend + '/?pr=50');
      }
      return { oldTab, afterTab, feedback, status, after, automaticAdditionalPosts: posts.length - 1 };
    });
    if (legacy) return;
    await step('product', 'follow-current-board-link', async () => {
      await page.click('#rerun-feedback a');
      const screen = await currentBoardScreen(page, prB.headSha, cases.bSecond.source.id, '검토 가능', cases.bSecond.event.observedAt);
      assert.deepEqual([screen.pr, screen.url, screen.sources], ['PR #50', stack.origin.frontend + '/?pr=50',
        [cases.bFirst.source.id, cases.bSecond.source.id]]);
      matchFullBoard((await api(boardPath)).value, before.board, contract.frontendChecks && contract.backendChecks ? 'CheckOverview' : 'Board');
      assert.equal((await checkpoint('b-open-before-explicit-click')).length, 1);
      return screen;
    });
    await step('product', 'explicit-b-rerun-and-failure-original', async () => {
      const feedback = await submitDemoRerun(page);
      const failed = cases.bRerun.source;
      const screen = await currentBoardScreen(page, prB.headSha, failed.id, '검토 보류', failed.observedAt);
      const after = await readB(stack, cases);
      checkB(after.board, prB, cases, true);
      assert.deepEqual(after.originals, before.originals);
      assert.deepEqual([screen.pr, screen.sources], ['PR #50', [cases.bFirst.source.id, failed.id]]);
      const original = await openSource(page, api, '#view a[data-evidence-id="' + failed.id + '"]', failed);
      await page.capture(join(output, 'windows-pr50-b-failure-source.png'));
      await page.click('#evidence-body a');
      const raw = await visibleOriginal(page, original.href);
      assert.deepEqual(raw.value, failed);
      await pause(idleMs);
      const posts = await checkpoint('after-explicit-b-click-and-original');
      assert.equal(posts.length, 2);
      const expected = checkPost(posts[1], stack.origin.frontend, prB.headSha, 200, contract);
      matchFullBoard(posts[1].response, after.board, expected.shape);
      return { feedback, screen, status: posts[1].status, after, original, jsonPath: raw.path };
    });
  } finally {
    await step('cleanup', 'save-browser-posts', async () => {
      try {
        if (trace) await checkpoint('end');
      } finally {
        try { await trace?.close(); }
        finally { await save(join(output, 'rerun-http.json'), requests); }
      }
      return { file: 'rerun-http.json', posts: requests.posts?.length ?? 0 };
    });
  }
}
