import assert from 'node:assert/strict';
import { targetSha } from './board-transfer-observer.mjs';
import { submitDemoRerun } from './rerun-control.mjs';
import { matchFullBoard, rerunRequest } from './rerun-response-contract.mjs';

export async function measureReportRerunRead(stack, page, network, number, variant, contract, openFullHistory = false) {
  const start = network.items.length;
  const feedback = await submitDemoRerun(page);
  const count = number === 48 ? 2052 : 4;
  assert.equal(feedback.message, `재실행 직전 조회 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 ${count.toLocaleString('ko-KR')}건입니다.`);
  const view = await page.waitFor(pr => {
    const rows = document.querySelectorAll('#view tbody tr');
    if (rows.length !== 4 || document.querySelector('#pr-number')?.textContent !== 'PR #' + pr) return false;
    return { sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
      reviewedAt: document.querySelector('#reviewed-at').dateTime };
  }, number);
  assert.deepEqual(view, { sha: targetSha, review: '검토 가능', reviewedAt: '2026-01-12T11:00:00Z' });

  const path = '/api/prs/' + number;
  const items = network.items.slice(start);
  const expectedRead = variant === 'before' ? path : path + '?include=checks';
  const post = rerunRequest(number, contract, items[1]?.info.path);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [
    ['GET', expectedRead], ['POST', post.path], ['GET', path + '/handoff?include=checks'],
  ]);
  const [preflight, rerun, refreshed] = await Promise.all(items.map(item => network.body(item)));
  const compact = variant === 'after';
  // 이 두 PR의 재실행 묶음은 비었다. 비교용 이력 탭은 재실행의 세 요청을 수집한 다음 사용자가 별도로 연다.
  let full = rerun.value, reference = { method: 'POST', path: post.path, shape: 'Board' };
  if (openFullHistory) {
    const mark = network.items.length;
    await page.click('#history-nav');
    await page.waitFor(total => document.querySelector('#view > p')?.innerText.includes('수신 이벤트 ' + total + '건'), count);
    const history = network.items.slice(mark);
    assert.deepEqual(history.map(({ info }) => [info.method, info.path]), [['GET', '/api/prs'], ['GET', path]]);
    const body = await network.body(history[1]);
    full = body.value;
    reference = { ...body.summary, shape: 'Board' };
  } else if (post.shape !== 'Board') {
    full = await stack.request(path, 'Board');
    reference = { method: 'GET', path, shape: 'Board' };
  }
  const preflightShape = compact ? 'CheckOverview' : 'Board';
  const ids = matchFullBoard(preflight.value, full, preflightShape);
  matchFullBoard(rerun.value, full, post.shape);
  assert.equal(ids.length, count);
  assert.equal(new Set(ids).size, count);
  assert.deepEqual(preflight.value.checks, rerun.value.checks);
  assert.deepEqual(rerun.value.checks, refreshed.value.checks);
  for (const board of [preflight.value, rerun.value]) {
    assert.deepEqual([board.pr.number, board.pr.headSha, board.reviewState, board.reviewedAt], [number, targetSha, 'reviewable', view.reviewedAt]);
  }
  const condition = JSON.parse(items[1].info.requestBody);
  assert.deepEqual(condition, { expectedHeadSha: targetSha });
  assert.deepEqual([refreshed.value.report.prNumber, refreshed.value.report.headSha, refreshed.value.report.reviewState],
    [number, targetSha, 'reviewable']);
  if (number === 48 && compact) assert.ok(preflight.bytes.length <= 48885);

  return {
    view, feedback: feedback.message, eventIds: ids.length, firstEventId: ids[0], lastEventId: ids.at(-1),
    conditionalPost: condition, preflightShape, postShape: post.shape, newEventIds: [],
    reference: { ...reference, historyRows: full.history.length, matchesPreflightAndPost: true },
    requests: [preflight, rerun, refreshed].map((body, index) => ({
      method: items[index].info.method, status: items[index].info.status, sha256: items[index].info.sha256, ...body.summary,
    })),
  };
}
