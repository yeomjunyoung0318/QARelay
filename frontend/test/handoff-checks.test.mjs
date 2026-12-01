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
const handoffPath = prPath + '/handoff?include=checks';
const reviewedAt = '2026-01-12T09:02:00Z';
const original = sample.checks[1];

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
  const normalRequests = ['GET /api/prs', 'GET ' + prPath, 'GET ' + handoffPath];

  async function openReport(body, { boardChecks = sample.checks, time = reviewedAt } = {}) {
    const pr = { number: sample.report.prNumber, headSha: sample.report.headSha, title: '인수인계 시점의 검사 결과',
      requiredChecks: boardChecks.filter(row => row.required).map(row => row.checkId) };
    resources.set('/api/prs', { schemaVersion: 1, prs: [pr] });
    resources.set(prPath, { schemaVersion: 1, pr, reviewedAt, reviewState: 'on_hold', checks: boardChecks, history: [] });
    resources.set(handoffPath, body);
    header = time;
    requests.length = 0;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + pr.number + '&view=handoff' });
    await page.waitFor(() => !!document.querySelector('#view section, #view button'));
    assert.deepEqual(requests, normalRequests);
  }

  function visibleRows() {
    return [...document.querySelectorAll('#view tbody tr')].map(row => ({
      name: row.cells[0].firstElementChild.textContent, required: row.cells[0].lastElementChild.textContent,
      state: row.querySelector('.badge').textContent, reason: row.cells[1].querySelector('.text-body-secondary')?.textContent,
      source: row.querySelector('a')?.getAttribute('href') ?? null,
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
      { name: 'checkout-flow', required: '필수', state: '미확인', reason: '원본 소실', source: null },
    ]);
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
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view a[data-evidence-id]')].map(a => a.href.slice(location.origin.length))),
      sample.report.evidence.map(source => source.sourceUrl));
    await page.tabTo('#view a[href="/?pr=46"]');
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('#view-title')?.textContent === '대상 커밋의 검사');
    assert.equal(await page.evaluate(() => document.querySelector('#pr-number').textContent), 'PR #46');
    assert.deepEqual(requests, [...normalRequests, 'GET /api/prs', 'GET ' + prPath]);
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
