import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { checkOverviewFixture } from './fixture-backend.mjs';

const headings = { handoff: '인수인계 보고서', history: '재실행 이력', checks: '대상 커밋의 검사' };
const route = (pr, view) => `/?pr=${pr}` + (view === 'checks' ? '' : '&view=' + view);
const querySuffix = { checks: '?include=checks', history: '', handoff: '/handoff?include=checks' };
const queries = (pr, view) => ['GET /api/prs', `GET /api/prs/${pr}` + querySuffix[view]];

async function readFixtures() {
  const resources = new Map(), prs = [];
  for (const [id, reviewState] of [['ev-checkout-blocked', 'on_hold'], ['ev-pr43-checkout-passed', 'reviewable']]) {
    const source = JSON.parse(await readFile(new URL(`../../contracts/examples/evidence/${id}.json`, import.meta.url), 'utf8'));
    const { prNumber, headSha, checkId, status, attempt, sequence, observedAt } = source;
    const pr = { number: prNumber, title: `결제 검사 PR ${prNumber}`, headSha, requiredChecks: [checkId] };
    const sourceUrl = '/api/evidence/' + id;
    const checks = [{ checkId, required: true, status, reason: 'observed', attempt, evidenceId: id, sourceUrl }];
    const history = [{ schemaVersion: 1, prNumber, headSha, checkId, status, attempt, sequence, observedAt,
      eventId: `event-checkout-${prNumber}`, evidenceId: id }];
    const report = { schemaVersion: 1, prNumber, headSha, generatedAt: observedAt, reviewState, scope: [checkId],
      unverified: prNumber === 42 ? [checkId] : [], evidence: [{ id, sourceUrl }], summaryMode: 'unavailable', summary: null };
    prs.push(pr);
    resources.set(sourceUrl, source);
    const board = { schemaVersion: 1, pr, reviewState, reviewedAt: observedAt, checks, history };
    resources.set(`/api/prs/${prNumber}`, board);
    resources.set(`/api/prs/${prNumber}?include=checks`, checkOverviewFixture(board));
    resources.set(`/api/prs/${prNumber}/handoff?include=checks`, { schemaVersion: 1, report, checks });
  }
  resources.set('/api/prs', { schemaVersion: 1, prs });
  assert.equal(prs[0].headSha, prs[1].headSha);
  return resources;
}

test('Windows Chrome의 같은 탭에서 다른 PR 열기', async t => {
  const resources = await readFixtures(), requests = [];
  const upstream = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    const body = req.method === 'GET' && resources.get(req.url);
    if (body?.report) res.setHeader('QA-Reviewed-At', resources.get('/api/prs/' + body.report.prNumber).reviewedAt);
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body || { schemaVersion: 1, error: '합성 경로 없음' }));
  });
  const work = fileURLToPath(new URL('../.qa-relay/', import.meta.url));
  await mkdir(work, { recursive: true });
  const root = await realpath(work), scratch = await mkdtemp(join(root, 'pr-navigation-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  t.after(async () => {
    try { await browser.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), root.toLowerCase());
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
  const browserRequests = [];
  await page.send('Network.enable');
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) browserRequests.push(request.method + ' ' + url.pathname + url.search);
  });

  async function checkScreen(pr, view, address = route(pr, view)) {
    await page.waitFor((number, title) => document.querySelector('#pr-number')?.textContent === 'PR #' + number &&
      document.querySelector('#view-title')?.textContent === title && document.querySelector('#view a[data-evidence-id]'), pr, headings[view]);
    const board = resources.get('/api/prs/' + pr);
    const state = await page.evaluate(() => ({
      address: location.pathname + location.search, selected: document.querySelector('#pr-select').value,
      currentPr: document.querySelector('#pr-links [aria-current]').getAttribute('href'),
      tab: document.querySelector('a.nav-link[aria-current]').id, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').textContent, time: document.querySelector('#reviewed-at').dateTime,
      ids: [...new Set([...document.querySelectorAll('#view a[data-evidence-id]')].map(link => link.dataset.evidenceId))],
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.deepEqual(state, { address, selected: String(pr), currentPr: route(pr, view), tab: view + '-nav', sha: board.pr.headSha,
      review: pr === 42 ? '검토 보류' : '검토 가능', time: board.reviewedAt, ids: [board.checks[0].evidenceId], overflow: 0 });
  }

  for (const view of Object.keys(headings)) {
    for (const width of [1440, 320]) {
      await t.test(`${headings[view]} · ${width}px에서 PR 전환`, async () => {
        const from = width === 320 ? 43 : 42, to = from === 42 ? 43 : 42;
        await page.viewport(width, 850);
        await page.send('Page.navigate', { url: 'about:blank' });
        await page.waitFor(() => location.href === 'about:blank');
        requests.length = 0;
        await page.send('Page.navigate', { url: stack.origin.frontend + route(from, view) });
        await checkScreen(from, view);
        assert.deepEqual(requests, queries(from, view));

        const start = browserRequests.length;
        const link = `#pr-links a[href="${route(to, view)}"]`;
        if (width === 320) {
          await page.tabTo('#pr-select');
          for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent',
            { type, key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
        } else {
          assert.ok(await page.evaluate(s => !!document.querySelector(s), link), '선택할 PR의 실제 링크 주소');
          await page.click(link);
        }
        await checkScreen(to, view);
        assert.deepEqual(requests, [...queries(from, view), ...queries(to, view)]);
        assert.deepEqual(browserRequests.slice(start), queries(to, view));

        if (view === 'handoff') {
          const output = process.env.QA_PR_SWITCH_CAPTURE_DIR;
          if (width === 320 && output) {
            await mkdir(output, { recursive: true });
            await page.evaluate(async () => { await document.fonts.ready; });
            await page.capture(join(output, 'pr-switch-handoff-320.png'));
          }
          const { evidenceId, sourceUrl } = resources.get('/api/prs/' + to).checks[0];
          const sourceLink = `#view a[data-evidence-id="${evidenceId}"]`;
          await page.tabTo(sourceLink);
          await page.key('Enter');
          const detail = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message') &&
            Object.fromEntries([...document.querySelectorAll('dialog dt')].map(term => [term.textContent, term.nextElementSibling.textContent])));
          assert.deepEqual([detail.PR, detail.SHA, detail['관찰 결과']],
            ['#' + to, resources.get(sourceUrl).headSha, to === 42 ? '환경 차단' : '통과']);
          assert.deepEqual(requests, [...queries(from, view), ...queries(to, view), 'GET ' + sourceUrl]);
          await page.key('Escape');
          await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), sourceLink);
        }
        await page.evaluate(() => history.back());
        await checkScreen(from, view);
        await page.evaluate(() => history.forward());
        await checkScreen(to, view);
        assert.ok(requests.every(request => request.startsWith('GET ')));
      });
    }
  }

  await t.test('직접 연 보고서에서 검사 결과 탭과 기본 주소 열기', async () => {
    await page.send('Page.navigate', { url: stack.origin.frontend + route(43, 'handoff') });
    await checkScreen(43, 'handoff');
    requests.length = 0;
    await page.click('#checks-nav');
    await checkScreen(43, 'checks');
    assert.deepEqual(requests, queries(43, 'checks'));
    await page.send('Page.navigate', { url: stack.origin.frontend + '/' });
    await checkScreen(42, 'checks', '/');
  });
});
