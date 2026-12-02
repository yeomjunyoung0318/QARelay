import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';
import { checkOverviewFixture } from './fixture-backend.mjs';

export async function testChecksFirst(t, { page, openBoard, visitBoard, pressRerun, requests, originals }) {
  const archive = new URL('../../ops/evidence/observability/board-transfer-browser/measured/pr48-board.json.gz', import.meta.url);
  const raw = gunzipSync(await readFile(archive));
  const recorded = JSON.parse(raw);
  const overview = checkOverviewFixture(recorded);
  assert.equal(recorded.history.length, 2052);
  assert.equal(overview.historyEventIds.length, 2052);
  assert.ok(!Object.hasOwn(overview, 'history'));
  const { eventId, evidenceId, ...observation } = recorded.history.find(event => event.evidenceId === 'ev-48-1-0-2');
  const path = '/api/evidence/' + evidenceId;
  originals.set(path, { ...observation, id: evidenceId, kind: 'check_result', executed: true, message: '이전 SHA 합성 검사 원본' });
  for (const [name, response, bytes] of [
    ['CheckOverview', checkOverviewFixture, Buffer.byteLength(JSON.stringify(overview))],
    ['구형 Board', () => raw, raw.length],
  ]) {
    await t.test(name + '로 검사 네 행을 연 뒤 다른 수집기의 이전 SHA 이벤트와 반복 재실행 비교', async () => {
      const board = structuredClone(recorded);
      await openBoard(board, 'checks', response);
      const screen = await page.evaluate(() => ({
        fetches: performance.getEntriesByType('resource').filter(e => e.initiatorType === 'fetch')
          .map(e => { const url = new URL(e.name); return [url.pathname + url.search, e.decodedBodySize]; }),
        sha: document.querySelector('#head-sha').textContent,
        time: document.querySelector('#reviewed-at').dateTime,
        state: document.querySelector('#review-state').textContent,
        rows: [...document.querySelectorAll('#view tbody tr')].map(row =>
          [row.cells[0].firstElementChild.textContent, row.querySelector('.badge').textContent, row.querySelector('a').getAttribute('href')]),
      }));
      assert.deepEqual(screen.fetches.map(([path]) => path), ['/api/prs', '/api/prs/48?include=checks']);
      assert.equal(screen.fetches[1][1], bytes);
      if (name === 'CheckOverview') assert.ok(bytes <= 48885);
      assert.deepEqual([screen.sha, screen.time, screen.state], [board.pr.headSha, board.reviewedAt, '검토 가능']);
      const labels = ['통과', '통과', '실패', '건너뜀'];
      assert.deepEqual(screen.rows, board.checks.map((row, i) => [row.checkId, labels[i], row.sourceUrl]));

      board.history.push({ ...observation, eventId: 'after-screen-previous-sha', attempt: 2, sequence: 1,
        observedAt: '2026-01-12T12:00:00Z', status: 'pending', evidenceId: null });
      const first = await pressRerun(board);
      assert.equal(first.message, '이전 화면 이후 검사 이벤트 1건이 새로 보입니다. 현재 이력 2,053건입니다.');
      assert.equal(first.state, '검토 가능');
      if (name === 'CheckOverview' && process.env.QA_CHECKS_FIRST_CAPTURE) {
        await page.viewport(1280, 840);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.capture(process.env.QA_CHECKS_FIRST_CAPTURE);
      }
      const repeated = await pressRerun(board);
      assert.equal(repeated.message, '이전 화면 이후 새로 보이는 검사 이벤트가 없습니다. 현재 이력 2,053건입니다.');
      const historyStart = requests.length;
      await page.click('#history-nav');
      const selector = '#view details a[data-evidence-id="' + evidenceId + '"]';
      await page.waitFor(css => document.querySelector(css)?.getClientRects().length > 0, selector);
      assert.deepEqual(requests.slice(historyStart), ['GET /api/prs', 'GET /api/prs/48']);
      assert.ok(await page.evaluate(({ selector, eventId }) => document.querySelector(selector).closest('li').innerText.includes(eventId),
        { selector, eventId }));
      const sourceStart = requests.length;
      await page.click(selector);
      const original = await sourceDialog(page);
      assert.deepEqual([original.id, original.facts.PR, original.facts.SHA, original.href],
        [evidenceId, '#48', observation.headSha, path]);
      assert.deepEqual(requests.slice(sourceStart), ['GET ' + path]);
      t.diagnostic('PR 48 ' + name + ' 첫 응답 ' + bytes + 'B · 검사 4행 · 비교 기준 2,052개');
    });
  }

  for (const [name, change, expected] of [
    ['이력 ID 목록 누락', data => { delete data.historyEventIds; }, '보드 응답'],
    ['이력 ID 목록 형식', data => { data.historyEventIds = null; }, '이력을 읽을 수 없습니다'],
    ['이벤트 ID 형식', data => { data.historyEventIds[0] = ' '; }, '식별자를 대조할 수 없습니다'],
    ['이벤트 ID 중복', data => { data.historyEventIds.push(data.historyEventIds[0]); }, '식별자를 대조할 수 없습니다'],
    ['두 이력 표현 혼용', data => { data.history = []; }, '보드 응답'],
    ['다른 PR의 검사', data => { data.pr = { ...data.pr, number: 49 }; }, '보드 응답'],
  ]) {
    await t.test(name + '에서는 검사 표를 숨기고 현재 주소 재조회 제공', async () => {
      const start = await visitBoard(recorded, 'checks', board => {
        const data = checkOverviewFixture(board);
        change(data);
        return data;
      });
      const error = await page.waitFor(() => {
        const notice = document.querySelector('#page-status');
        const retry = notice?.querySelector('a');
        if (!retry || notice.hidden || !document.querySelector('#board').hidden) return false;
        return [notice.textContent, retry.href === location.href, retry.textContent];
      });
      assert.ok(error[0].includes(expected), error[0]);
      assert.deepEqual(error.slice(1), [true, '다시 조회']);
      assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET /api/prs/48?include=checks']);
    });
  }
}
