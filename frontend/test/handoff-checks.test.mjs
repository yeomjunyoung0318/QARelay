import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';

const example = new URL('../../contracts/examples/handoff-with-checks.json', import.meta.url);
const sample = JSON.parse(await readFile(example, 'utf8'));
const prPath = '/api/prs/' + sample.report.prNumber;
const checksPath = prPath + '?include=checks';
const handoffPath = prPath + '/handoff?include=checks';
const reviewedAt = '2026-01-12T09:02:00Z';
const original = sample.checks[1];
const submittedLink = '#view tbody a[href*="view=history"]';
const historyRequests = ['GET /api/prs', 'GET ' + prPath];
const checksRequests = ['GET /api/prs', 'GET ' + checksPath];

test('Windows Chrome 인수인계 보고서의 검사별 원본', async t => {
  const requests = [];
  const resources = new Map();
  let header;
  const upstream = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    const body = req.method === 'GET' && resources.get(req.url);
    if (req.url === handoffPath && header !== null) res.setHeader('QA-Reviewed-At', header);
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body || { schemaVersion: 1, error: '합성 원본 없음' }));
  });
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(join(temp, 'qa-handoff-checks-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  t.after(async () => {
    try { await browser.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), temp.toLowerCase());
      await rm(scratch, { recursive: true, maxRetries: 4, retryDelay: 100 });
    }
  });
  await stack.prepare();
  upstream.listen(stack.ports.backend, '127.0.0.1');
  await once(upstream, 'listening');
  await stack.start('frontend');
  const environment = await browser.open();
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  const page = browser.page;
  const normalRequests = ['GET /api/prs', 'GET ' + handoffPath];

  async function openReport(body, { boardChecks = sample.checks, time = reviewedAt } = {}) {
    const pr = { number: sample.report.prNumber, headSha: sample.report.headSha, title: '인수인계 시점의 검사 결과',
      requiredChecks: boardChecks.filter(row => row.required).map(row => row.checkId) };
    resources.set('/api/prs', { schemaVersion: 1, prs: [pr] });
    const board = { schemaVersion: 1, pr, reviewedAt, reviewState: 'on_hold', checks: boardChecks, history: [] };
    resources.set(prPath, board);
    resources.set(checksPath, board); // 구형 백엔드는 검사 쿼리에도 같은 Board를 반환한다.
    resources.set(handoffPath, body);
    header = time;
    requests.length = 0;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + pr.number + '&view=handoff' });
    await page.waitFor(() => !!document.querySelector('#view section, #view button'));
    assert.deepEqual(requests, normalRequests);
  }

  async function openSubmittedReport(reason) {
    const details = structuredClone(sample);
    const [, checkout, missing] = details.checks;
    Object.assign(checkout, { status: 'unknown', reason, attempt: 2, evidenceId: null, sourceUrl: null });
    Object.assign(missing, { status: 'not_run', reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null });
    details.report.unverified = [checkout.checkId, missing.checkId];
    details.report.evidence = details.report.evidence.slice(0, 1);
    await openReport(details, { boardChecks: details.checks });
    const board = resources.get(prPath);
    const submissions = ['clock', 'workflow'].map((label, index) => {
      const id = 'ev-46-submitted-' + label;
      const observation = { schemaVersion: 1, prNumber: board.pr.number, headSha: board.pr.headSha, checkId: checkout.checkId,
        attempt: 2, sequence: index + 1, status: 'passed', observedAt: '2026-01-12T11:00:00Z' };
      resources.set('/api/evidence/' + id, { ...observation, id, kind: index ? 'workflow_result' : 'check_result',
        executed: true, message: '제출된 합성 결과' });
      return { ...observation, evidenceId: id, eventId: 'event-46-submitted-' + label,
        observedAt: `2026-01-12T11:00:00.00000${index + 1}Z` };
    });
    board.history.push(...submissions);
    return board;
  }

  function visibleRows() {
    return [...document.querySelectorAll('#view tbody tr')].map(row => ({
      name: row.cells[0].firstElementChild.textContent, required: row.cells[0].lastElementChild.textContent,
      state: row.querySelector('.badge').textContent, reason: row.cells[1].querySelector('.text-body-secondary')?.textContent,
      source: row.querySelector('a[data-evidence-id]')?.getAttribute('href') ?? null,
    }));
  }

  await t.test('AI 비활성 PR 46의 세 행과 필수 실패 원본을 320px에서 키보드로 열기', async () => {
    await page.viewport(320, 800);
    await openReport(sample);
    assert.deepEqual(await page.evaluate(visibleRows), [
      { name: 'unit-tests', required: '필수', state: '통과', source: '/api/evidence/ev-724f1' },
      { name: 'checkout-flow', required: '필수', state: '실패', source: '/api/evidence/ev-1bd52' },
      { name: 'report-format', required: '선택', state: '실패', source: '/api/evidence/ev-c8513' },
    ]);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('요약 미제공')));
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view a[data-evidence-id]').length), 3);
    assert.deepEqual(await page.evaluate(() => [innerWidth,
      document.documentElement.scrollWidth - document.documentElement.clientWidth]), [320, 0]);
    const link = '#view a[data-evidence-id="ev-1bd52"]';
    await page.tabTo(link);
    assert.ok(await page.evaluate(s => document.activeElement.matches(s + ':focus-visible'), link));
    const output = process.env.QA_HANDOFF_CAPTURE_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      const height = await page.evaluate(() => Math.ceil(document.querySelector('#view').getBoundingClientRect().height));
      await page.viewport(320, height + 32);
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('#view').scrollIntoView({ block: 'start', behavior: 'instant' });
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      await page.capture(join(output, 'checks-320.png'));
      await page.viewport(320, 800);
    }
    resources.set(original.sourceUrl, { schemaVersion: 1, id: original.evidenceId, prNumber: sample.report.prNumber,
      headSha: sample.report.headSha, checkId: original.checkId, attempt: 1, sequence: 1, status: 'failed',
      observedAt: '2026-01-12T09:01:00Z', kind: 'check_result', executed: true, message: '합성 결제 검사 결과' });
    await page.key('Enter');
    const dialogFacts = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message') &&
      Object.fromEntries([...document.querySelectorAll('dialog dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
    assert.deepEqual([dialogFacts['PR'], dialogFacts['SHA'], dialogFacts['검사'], dialogFacts['관찰 결과']],
      ['#46', sample.report.headSha, 'checkout-flow', '실패']);
    await page.key('Escape');
    await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), link);
    assert.deepEqual(requests, [...normalRequests, 'GET ' + original.sourceUrl]);
  });

  await t.test('원본 없는 미실행·미확인 행의 사유와 빈 보고서', async () => {
    const details = structuredClone(sample);
    details.checks = details.checks.slice(0, 2);
    Object.assign(details.checks[0], { status: 'not_run', reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null });
    Object.assign(details.checks[1], { status: 'unknown', reason: 'evidence_missing', evidenceId: null, sourceUrl: null });
    details.report.evidence = [];
    details.report.scope = details.report.unverified = details.checks.map(row => row.checkId);
    await openReport(details, { boardChecks: details.checks });
    assert.deepEqual(await page.evaluate(visibleRows), [
      { name: 'unit-tests', required: '필수', state: '미실행', reason: '대상 SHA의 검사 이벤트 없음', source: null },
      { name: 'checkout-flow', required: '필수', state: '미확인', reason: '현재 원본 확인 불가', source: null },
    ]);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view tbody tr')].map(row =>
      row.cells[3].querySelector('a')?.getAttribute('aria-label') ?? null)), [null, 'checkout-flow 1차 제출 이력 보기']);
    details.checks = [];
    details.report.scope = details.report.unverified = [];
    await openReport(details, { boardChecks: [] });
    assert.deepEqual(await page.evaluate(visibleRows), []);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('보고서에 포함된 검사가 없습니다.')));
  });

  await t.test('데모 요약의 인용과 검사별 근거, 입력 밖 인용은 요약 미제공', async () => {
    const details = structuredClone(sample);
    details.report.summaryMode = 'demo';
    details.report.summary = { schemaVersion: 1, mode: 'demo', summary: '합성 결제 검사가 실패했다.',
      unresolved: ['결제 결과 확인'], nextSteps: ['필수 결제 검사의 원본 열기'], evidenceIds: [original.evidenceId] };
    await openReport(details);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view section')].map(card =>
      [card.querySelector('h3').textContent, ...[...card.querySelectorAll('a')].map(a => a.dataset.evidenceId)])),
    [['보고서 기준', ...details.checks.map(row => row.evidenceId)], ['데모 요약', original.evidenceId]]);
    details.report.summary.evidenceIds = ['ev-unrelated'];
    await openReport(details);
    assert.equal((await page.evaluate(visibleRows)).length, 3);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('요약 미제공') &&
      !document.querySelector('#view a[data-evidence-id="ev-unrelated"]')));
  });

  await t.test('이전 서버의 원본 목록과 같은 PR의 검사 보드로 이동', async () => {
    await openReport(sample.report);
    assert.deepEqual(await page.evaluate(visibleRows), []);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view a[href*="view=history"]').length), 0);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view a[data-evidence-id]')].map(a => a.href.slice(location.origin.length))),
      sample.report.evidence.map(source => source.sourceUrl));
    await page.tabTo('#view a[href="/?pr=46"]');
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '대상 커밋의 검사');
    assert.equal(await page.evaluate(() => document.querySelector('#pr-number').textContent), 'PR #46');
    assert.deepEqual(requests, [...normalRequests, ...checksRequests]);
  });

  for (const [view, reason, sequence, kind] of [
    ['보고서', 'not_check_result', 2, '상위 작업'], ['검사 보드', 'evidence_mismatch', 1, '개별 검사'],
  ]) {
    await t.test(view + '에서 5행 밖의 2차 제출을 찾아 한 원본만 열고 뒤로 이동', async () => {
      await page.viewport(320, 800);
      const board = await openSubmittedReport(reason);
      const [clock, workflow] = board.history;
      if (view === '검사 보드') {
        await page.click('#checks-nav');
        await page.waitFor(() => document.querySelector('#view-title')?.textContent === '대상 커밋의 검사');
      }
      const from = await page.evaluate(() => location.href);
      const prefix = view === '검사 보드' ? [...normalRequests, ...checksRequests] : normalRequests;
      assert.deepEqual(requests, prefix);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
      const url = '/?pr=46&view=history&headSha=' + board.pr.headSha + '&checkId=checkout-flow&attempt=2';
      assert.deepEqual(await page.evaluate(s => {
        const link = document.querySelector(s);
        return [link.getAttribute('href'), link.getAttribute('aria-label'), link.textContent, link.closest('td').innerText,
          ...[...document.querySelectorAll('#view tbody tr')].map(row => row.querySelectorAll('a[data-evidence-id]').length),
          document.querySelectorAll('#view tbody a[href*="view=history"]').length];
      }, submittedLink), [url, 'checkout-flow 2차 제출 이력 보기', '제출 이력 보기', '유효한 원본 없음\n제출 이력 보기', 1, 0, 0, 1]);
      // 이동 중 더 최근 회차가 수집되고 같은 시도 번호는 다른 PR·SHA·검사에도 존재한다.
      board.history.push(...Array.from({ length: 6 }, (_, i) => ({ ...clock, attempt: i + 3, eventId: 'event-new-' + i, evidenceId: 'ev-new-' + i })),
        { ...clock, prNumber: 47, eventId: 'event-other-pr', evidenceId: 'ev-other-pr' },
        { ...clock, headSha: '7'.repeat(40), eventId: 'event-other-sha', evidenceId: 'ev-other-sha' },
        { ...clock, checkId: 'unit-tests', eventId: 'event-other-check', evidenceId: 'ev-other-check' });
      await page.tabTo(submittedLink);
      assert.ok(await page.evaluate(s => document.activeElement.matches(s + ':focus-visible'), submittedLink));
      const capture = process.env.QA_SUBMITTED_HISTORY_CAPTURE_DIR;
      if (capture) {
        await mkdir(capture, { recursive: true });
        if (view === '검사 보드') await page.capture(join(capture, 'submitted-board-320.png'), true);
        else {
          await page.evaluate(s => document.querySelector(s).closest('table').previousElementSibling.scrollIntoView({ behavior: 'instant' }), submittedLink);
          await page.capture(join(capture, 'submitted-report-320.png'));
        }
      }
      await page.key('Enter');
      await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
      assert.deepEqual(await page.evaluate(() => [location.pathname + location.search,
        document.querySelector('#review-state').textContent, document.querySelectorAll('#view details').length,
        [...document.querySelectorAll('#view li strong')].map(el => el.textContent),
        [...document.querySelectorAll('#view [data-evidence-id]')].map(el => el.dataset.evidenceId),
        innerWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth]),
      [url, '검토 보류', 1, ['2차 · 순번 2', '2차 · 순번 1'], [workflow.evidenceId, clock.evidenceId], 320, 0]);
      assert.deepEqual(requests, [...prefix, ...historyRequests]);
      const selected = sequence === 2 ? workflow : clock;
      const source = '[data-evidence-id="' + selected.evidenceId + '"]';
      assert.equal(await page.tabTo(source), sequence === 2 ? 1 : 2);
      if (capture && view === '보고서') {
        await page.evaluate(() => document.querySelector('#view').scrollIntoView({ behavior: 'instant' }));
        await page.capture(join(capture, 'submitted-attempt-320.png'));
      }
      await page.key('Enter');
      const facts = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message') &&
        Object.fromEntries([...document.querySelectorAll('dialog dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
      assert.deepEqual([facts.PR, facts.SHA, facts['검사'], facts['시도 · 순번'], facts['원본 종류'], facts['관찰 결과']],
        ['#46', board.pr.headSha, 'checkout-flow', '2차 · 순번 ' + sequence, kind, '통과']);
      assert.deepEqual(requests, [...prefix, ...historyRequests, 'GET /api/evidence/' + selected.evidenceId]);
      await page.key('Escape');
      await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), source);
      await page.evaluate(() => history.back());
      await page.waitFor((href, s) => location.href === href && !!document.querySelector(s), from, submittedLink);
      assert.equal(await page.evaluate(() => document.querySelector('#review-state').textContent), '검토 보류');
    });
  }

  await t.test('한 시도에 제출된 순번 일곱 건을 한 번에 표시', async () => {
    const board = await openSubmittedReport('not_check_result');
    for (let sequence = 3; sequence <= 7; sequence++) {
      board.history.push({ ...board.history[1], sequence, eventId: 'event-seq-' + sequence, evidenceId: 'ev-seq-' + sequence });
    }
    await page.click(submittedLink);
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view li strong')].map(el => el.textContent)),
      [7, 6, 5, 4, 3, 2, 1].map(n => '2차 · 순번 ' + n));
    assert.deepEqual(requests, [...normalRequests, ...historyRequests]);
  });

  await t.test('대상이 바뀌면 이전 SHA의 정확한 시도만 표시', async () => {
    const board = await openSubmittedReport('not_check_result');
    const retained = board.history[1];
    board.pr.headSha = '7'.repeat(40);
    board.history = [retained, { ...retained, headSha: board.pr.headSha, evidenceId: 'ev-new-head' }];
    await page.click(submittedLink);
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    assert.equal(await page.evaluate(() => document.querySelector('#head-sha').textContent), board.pr.headSha);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view li')].map(li =>
      [li.querySelector('a').dataset.evidenceId, li.innerText.includes('이전 SHA')])), [[retained.evidenceId, true]]);
    assert.deepEqual(requests, [...normalRequests, ...historyRequests]);
  });

  for (const change of ['새 SHA', '다른 시도']) {
    await t.test(change + '만 남으면 부재 안내에서 같은 PR의 전체 이력으로 이동', async () => {
      const board = await openSubmittedReport('evidence_missing');
      if (change === '새 SHA') board.pr.headSha = '7'.repeat(40);
      board.history = [{ ...board.history[0], headSha: board.pr.headSha,
        attempt: change === '다른 시도' ? 3 : 2, evidenceId: 'ev-other-target' }];
      await page.click(submittedLink);
      await page.waitFor(() => document.activeElement.textContent === 'checkout-flow 2차에 일치하는 제출이 없습니다.');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view [data-evidence-id], #view li').length), 0);
      assert.deepEqual(requests, [...normalRequests, ...historyRequests]);
      await page.key('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '/?pr=46&view=history');
      await page.key('Enter');
      await page.waitFor(() => document.querySelector('#view-title')?.textContent === '재실행 이력');
      assert.equal(await page.evaluate(() => document.querySelector('#view details').open), false);
      assert.equal(await page.evaluate(() => document.querySelector('#view li a').dataset.evidenceId), 'ev-other-target');
      assert.deepEqual(requests, [...normalRequests, ...historyRequests, ...historyRequests]);
    });
  }

  await t.test('일부만 지정하거나 중복 지정한 주소가 전체 이력을 자동 선택하지 않음', async () => {
    const board = await openSubmittedReport('evidence_mismatch');
    const partial = '/?pr=46&view=history&headSha=' + board.pr.headSha + '&checkId=checkout-flow';
    for (const url of [partial, partial + '&attempt=2&attempt=3']) {
      await page.send('Page.navigate', { url: stack.origin.frontend + url });
      await page.waitFor(href => location.search === href.slice(1) &&
        document.activeElement.textContent === '제출 이력의 대상을 확인할 수 없습니다.', url);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view li, #view [data-evidence-id]').length), 0);
    }
    assert.deepEqual(requests, [...normalRequests, ...historyRequests, ...historyRequests]);
  });

  for (const [label, change, time] of [
    ['검사 누락', d => d.checks.pop()], ['범위 중복', d => { d.report.scope[1] = d.report.scope[0]; }],
    ['행의 대상 혼입', d => { d.checks[0].headSha = 'a'.repeat(40); }],
    ['원본 ID 중복', d => { d.report.evidence[1] = d.report.evidence[0]; }],
    ['다른 원본 경로', d => { d.checks[1].sourceUrl = d.checks[0].sourceUrl; }],
    ['잘못된 필수 구분', d => { d.checks[0].required = 'true'; }],
    ['알 수 없는 상태 코드', d => { d.checks[0].status = 'complete'; }],
    ['근거 없는 통과', d => { Object.assign(d.checks[0], { evidenceId: null, sourceUrl: null }); d.report.evidence.shift(); }],
    ['시각 누락', () => {}, null], ['상세 행 필드 누락', d => { delete d.checks; }],
  ]) {
    await t.test(label + ' 시 재조회 경로만 표시', async () => {
      const details = structuredClone(sample);
      change(details);
      await openReport(details, { time });
      assert.ok(await page.evaluate(() => document.querySelector('#view')?.innerText.includes('보고서 조회 실패')));
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view table, #view dl, #view [data-evidence-id]').length), 0);
      assert.equal(await page.evaluate(() => document.querySelector('#view a')?.getAttribute('href')), '/?pr=46&view=handoff');
    });
  }

  await t.test('보고서 다시 조회로 현재 응답의 세 행 복구', async () => {
    await openReport({ schemaVersion: 1, report: sample.report, checks: [] });
    resources.set(handoffPath, sample);
    await page.tabTo('#view button');
    await page.key('Space');
    await page.waitFor(() => document.querySelectorAll('#view tbody tr').length === 3);
    assert.deepEqual(requests, [...normalRequests, 'GET ' + handoffPath]);
  });
});
