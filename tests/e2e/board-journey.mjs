import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { observeBrowserRequests } from './board-transfer-observer.mjs';
import { chromeResponse, firstViewContracts } from './browser-response-contracts.mjs';
import { loadJson, roundMs } from './local-product.mjs';
import { submitDemoRerun } from './rerun-control.mjs';
import { matchFullBoard, rerunRequest } from './rerun-response-contract.mjs';

const blocked = 'a[data-evidence-id="ev-checkout-blocked"]';
const expectedLabels = {
  'unit-tests': '통과', 'checkout-flow': '환경 차단', 'report-format': '실패',
  accessibility: '건너뜀', 'browser-compat': '미실행', visual: '진행 중', coverage: '미확인',
};
const viewText = text => document.querySelector('#view')?.innerText.includes(text);
const readRows = () => Object.fromEntries([...document.querySelectorAll('tbody tr')].map(row =>
  [row.cells[0].firstElementChild.textContent, row.cells[1].querySelector('.badge')?.innerText]));
const hold = (ctx, ms) => ctx.clip?.active ? pause(ms) : Promise.resolve();
const picture = (ctx, name, full = false) => ctx.browser.page.capture(join(ctx.output, 'windows-' + name + '.png'), full);
const requestDetails = items => items.map(({ id, info }) => ({ requestId: id, ...info }));

export async function initialScreen(ctx, observer) {
  const page = ctx.browser.page;
  const network = observer ?? await observeBrowserRequests(page, ctx.stack.origin.frontend, false);
  ctx.browserRequests = network;
  ctx.viewContracts ??= firstViewContracts(await loadJson(join(ctx.source, 'contracts/v1.schema.json')), ctx.baseline.pr.number);
  const start = network.items.length;
  await page.send('Page.navigate', { url: ctx.stack.origin.frontend + '/' });
  await page.waitFor(() => document.querySelectorAll('tbody tr').length === 7);
  const rows = await page.evaluate(readRows);
  assert.deepEqual(rows, expectedLabels);
  assert.equal(await page.evaluate(() => document.querySelector('#review-state').innerText), '검토 보류');
  assert.equal(await page.evaluate(() => document.querySelector('#head-sha').textContent), ctx.baseline.pr.headSha);
  assert.match(await page.evaluate(() => document.title), /PR #42/);
  const contract = ctx.viewContracts.checks;
  const items = network.items.slice(start);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['GET', '/api/prs'], ['GET', contract.path]]);
  const [selection, checks] = await Promise.all(items.map(item => network.body(item)));
  ctx.http?.push(chromeResponse(contract, items[1], checks));
  ctx.firstChecks = { shape: contract.shape, requestId: items[1].id, requests: requestDetails(items), response: checks.value };
  assert.deepEqual(selection.value.prs.find(pr => pr.number === 42), ctx.baseline.pr);
  matchFullBoard(checks.value, ctx.baseline, contract.shape);
  await picture(ctx, 'initial');
  return rows;
}

export async function keyboardSource(ctx) {
  const page = ctx.browser.page;
  await hold(ctx, 5000);
  await page.key('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), '본문으로 이동');
  await page.key('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
  const tabs = await page.tabTo(blocked);
  await page.key('Enter');
  await page.waitFor(() => document.querySelector('dialog[open] .evidence-message'));
  const detail = await page.evaluate(() => ({
    text: document.querySelector('dialog').innerText, closeFocused: document.activeElement.matches('dialog button'),
    source: document.querySelector('#evidence-body a').getAttribute('href'),
  }));
  assert.ok(detail.closeFocused);
  assert.ok(detail.text.includes('실행하지 않음') && detail.text.includes('개별 검사'));
  assert.equal(detail.source, '/api/evidence/ev-checkout-blocked');
  await picture(ctx, 'keyboard-source');
  await hold(ctx, 5000);
  await page.key('Escape');
  assert.equal(await page.evaluate(s => !document.querySelector('dialog').open && document.activeElement.matches(s), blocked), true);
  await page.key('Enter');
  await page.waitFor(() => document.querySelector('dialog[open] #evidence-body a'));
  await page.tabTo('#evidence-body a');
  await page.key('Enter');
  await page.waitFor(() => location.pathname.startsWith('/api/evidence/') && document.querySelector('pre'));
  const raw = await page.evaluate(() => JSON.parse(document.querySelector('pre').textContent));
  assert.equal(raw.id, 'ev-checkout-blocked');
  assert.equal(raw.executed, false);
  await page.evaluate(() => history.back());
  await page.waitFor(() => document.querySelector('tbody tr'));
  if (await page.evaluate(() => document.querySelector('dialog').open)) await page.key('Escape');
  return { tabsFromMain: tabs, source: detail.source, closeFocused: true, restoredFocus: true, executed: raw.executed };
}

export async function narrowScreen(ctx) {
  const page = ctx.browser.page;
  await page.viewport(320, 740);
  try {
    const widths = await page.evaluate(() => ({
      viewport: innerWidth, client: document.documentElement.clientWidth, document: document.documentElement.scrollWidth,
      rows: document.querySelectorAll('tbody tr').length,
      prSelectorVisible: Boolean(document.querySelector('#pr-select').getClientRects().length),
    }));
    assert.equal(widths.viewport, 320);
    assert.equal(widths.document, widths.client, '세로 스크롤바를 제외한 내용 영역에서 가로 넘침');
    assert.equal(widths.rows, 7);
    assert.ok(widths.prSelectorVisible);
    await picture(ctx, 'narrow', true);
    await hold(ctx, 4000);
    return widths;
  } finally { await page.viewport(1440, 1000); }
}

export async function initialHistory(ctx) {
  const page = ctx.browser.page;
  await page.click('#history-nav');
  await page.waitFor(viewText, '수신 이벤트 8건');
  const entries = await page.evaluate(() => [...document.querySelectorAll('#view details[open] li')].map(row => row.innerText));
  const old = ctx.demo.initialEvents.find(event => event.headSha !== ctx.baseline.pr.headSha);
  assert.ok(entries.some(text => text.includes(old.headSha) && text.includes('이전 SHA') && text.includes('통과')));
  assert.ok(entries.some(text => text.includes(ctx.baseline.pr.headSha) && text.includes('환경 차단')));
  await picture(ctx, 'initial-history');
  await hold(ctx, 4000);
  return { currentSha: ctx.baseline.pr.headSha, previousSha: old.headSha, history: 8 };
}

async function checkReportScreen(ctx, label, api) {
  const page = ctx.browser.page;
  await page.waitFor(viewText, label);
  const observed = await page.evaluate(() => {
    const values = Object.fromEntries([...document.querySelectorAll('#view dt')].map(dt => [dt.innerText, dt.nextElementSibling.textContent]));
    const links = [...new Set([...document.querySelectorAll('#view a[data-evidence-id]')].map(a => a.getAttribute('href')))].sort();
    return { values, links };
  });
  assert.equal(observed.values['결과 기준 SHA'], api.headSha);
  assert.equal(observed.values['검토 상태'], api.reviewState === 'reviewable' ? '검토 가능' : '검토 보류');
  assert.match(observed.values['생성 시각'], / UTC$/);
  assert.deepEqual(observed.values['검사 범위'].split(', ').sort(), [...api.scope].sort());
  assert.deepEqual(observed.values['미확인 검사'].split(', ').sort(), [...api.unverified].sort());
  assert.deepEqual(observed.links, api.evidence.map(e => e.sourceUrl).sort());
  return { label, scope: api.scope.length, unverified: api.unverified.length, originals: observed.links.length,
    generatedAt: observed.values['생성 시각'] };
}

export async function initialReport(ctx) {
  const network = ctx.browserRequests;
  const start = network.items.length;
  await ctx.browser.page.click('#handoff-nav');
  const observed = await checkReportScreen(ctx, '데모 요약', ctx.initialReport);
  const contract = ctx.viewContracts.report;
  const items = network.items.slice(start);
  const requests = [['GET', '/api/prs']];
  // 초기 프론트는 보고서로 이동할 때도 선택한 PR의 전체 보드를 먼저 읽었다.
  if (ctx.viewContracts.checks.shape === 'Board' && items.length === 3) {
    requests.push(['GET', ctx.viewContracts.checks.path]);
  }
  requests.push(['GET', contract.path]);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), requests);
  const item = items.at(-1);
  const received = await network.body(item);
  ctx.http.push(chromeResponse(contract, item, received));
  ctx.firstBrowserReport = { shape: contract.shape, requestId: item.id, requests: requestDetails(items) };
  const detailed = contract.shape === 'HandoffWithChecks';
  const report = detailed ? received.value.report : received.value;
  if (detailed) assert.deepEqual(received.value.checks, ctx.baseline.checks);
  assert.equal(observed.generatedAt, report.generatedAt.replace('T', ' ').replace(/Z$/, ' UTC'));
  // 직접 조회한 보고서와 Chrome 보고서는 생성 시각만 각각의 요청에서 결정한다.
  assert.deepEqual(report, { ...ctx.initialReport, generatedAt: report.generatedAt });
  await picture(ctx, 'initial-report');
  await hold(ctx, 4500);
  return observed;
}

async function readProductRerun(ctx, start) {
  const contract = rerunRequest(ctx.baseline.pr.number, ctx.rerunContract);
  const items = ctx.browserRequests.items.slice(start);
  assert.deepEqual(items.map(({ info }) => [info.method, info.path]), [['POST', contract.path]]);
  const [item] = items;
  const request = JSON.parse(item.info.requestBody ?? '{}');
  assert.deepEqual(request, ctx.rerunContract.conditional ? { expectedHeadSha: ctx.baseline.pr.headSha } : {});
  const received = await ctx.browserRequests.body(item);
  const row = { ...chromeResponse(contract, item, received), action: 'rerun', request };
  ctx.http.push(row);
  return row;
}

export async function firstRerun(ctx) {
  const page = ctx.browser.page;
  await page.click('#checks-nav');
  await page.waitFor(() => document.querySelector('a[data-evidence-id="ev-checkout-blocked"]'));
  await page.evaluate(() => {
    document.querySelector('#rerun').addEventListener('click', event => {
      if (!event.isTrusted) return;
      sessionStorage.setItem('e2eRerunClick', performance.timeOrigin + performance.now());
      const deadline = performance.now() + 8000;
      function observe() {
        const badge = document.querySelector('#review-state');
        if (badge.innerText === '검토 가능' && badge.getClientRects().length) {
          window.e2eBoardFrame = performance.timeOrigin + performance.now();
        } else if (performance.now() < deadline) requestAnimationFrame(observe);
      }
      requestAnimationFrame(observe);
    }, { capture: true, once: true });
    document.querySelector('#handoff-nav').addEventListener('click', () => {
      sessionStorage.setItem('e2eReportClick', performance.timeOrigin + performance.now());
    }, { capture: true, once: true });
  });
  const marker = ctx.browserRequests.items.length;
  await page.click('#rerun');
  const boardFrame = await page.waitFor(() => window.e2eBoardFrame);
  const start = await page.evaluate(() => Number(sessionStorage.getItem('e2eRerunClick')));
  ctx.timing = { n: 1, clickUtc: new Date(start).toISOString(), reviewFrameUtc: new Date(boardFrame).toISOString(),
    clickToReviewMs: roundMs(boardFrame - start) };
  const post = await readProductRerun(ctx, marker);
  await page.click('#handoff-nav');
  const reportFrame = await page.waitFor(async () => {
    const header = [...document.querySelectorAll('#view h3')].find(item => item.innerText === '데모 요약');
    if (!header?.getClientRects().length || document.querySelector('#review-state').innerText !== '검토 가능') return false;
    await new Promise(resolve => requestAnimationFrame(resolve));
    return performance.timeOrigin + performance.now();
  });
  const reportClick = await page.evaluate(() => Number(sessionStorage.getItem('e2eReportClick')));
  assert.ok(start > 0 && start <= boardFrame && boardFrame <= reportClick && reportClick <= reportFrame);
  const board = await ctx.stack.board();
  matchFullBoard(post.body, board, post.shape);
  assert.equal(board.reviewState, 'reviewable');
  assert.equal(board.history.length, 9);
  assert.equal(board.pr.headSha, ctx.baseline.pr.headSha);
  assert.deepEqual(board.checks.filter(c => c.required).map(c => c.status), ['passed', 'passed']);
  ctx.rerunBoard = board;
  ctx.rerunReport = await ctx.stack.handoff();
  await checkReportScreen(ctx, '데모 요약', ctx.rerunReport);
  await picture(ctx, 'rerun-report');
  await hold(ctx, 4500);
  Object.assign(ctx.timing, { reportFrameUtc: new Date(reportFrame).toISOString(),
    clickToReportMs: roundMs(reportFrame - start), reportLinkToReportMs: roundMs(reportFrame - reportClick) });
  return ctx.timing;
}

export async function repeatedRerun(ctx) {
  const page = ctx.browser.page;
  await page.click('#checks-nav');
  await page.waitFor(() => document.querySelector('a[data-evidence-id="ev-checkout-pass"]'));
  const rows = await page.evaluate(readRows);
  assert.equal(rows['checkout-flow'], '통과');
  assert.equal(rows['report-format'], '실패');
  assert.ok(await page.evaluate(() => document.querySelector('a[data-evidence-id="ev-report"]').closest('tr').innerText.includes('선택')));
  assert.ok(await page.evaluate(() => document.querySelector('a[data-evidence-id="ev-checkout-pass"]').closest('tr').innerText.includes('2차')));
  await picture(ctx, 'reviewable');
  await hold(ctx, 4500);
  const marker = ctx.browserRequests.items.length;
  await submitDemoRerun(page);
  const post = await readProductRerun(ctx, marker);
  const twice = await ctx.stack.board();
  matchFullBoard(post.body, twice, post.shape);
  assert.deepEqual(twice, ctx.rerunBoard);
  await page.click('#history-nav');
  await page.waitFor(viewText, '수신 이벤트 9건');
  const ids = await page.evaluate(() => [...document.querySelectorAll('#view ol li a')].map(a => a.dataset.evidenceId));
  assert.deepEqual(ids.sort(), twice.history.map(event => event.evidenceId).sort());
  await picture(ctx, 'rerun-history');
  await hold(ctx, 4500);
  return { rerunClicks: 2, eventsAfterFirst: 9, eventsAfterSecond: twice.history.length, optionalFailure: 'report-format' };
}

export async function unavailableScreen(ctx) {
  const page = ctx.browser.page;
  await page.click('#handoff-nav');
  const report = await checkReportScreen(ctx, '요약 미제공', ctx.offlineReport);
  await picture(ctx, 'ai-stopped');
  await hold(ctx, 5000);
  await page.click('a[data-evidence-id="ev-checkout-pass"]');
  await page.waitFor(() => document.querySelector('dialog[open] .evidence-message'));
  assert.ok(await page.evaluate(() => document.querySelector('dialog').innerText.includes('실행함')));
  await page.key('Escape');
  return report;
}

export async function recoveredScreen(ctx) {
  await ctx.browser.page.send('Page.reload', { ignoreCache: true });
  return checkReportScreen(ctx, '데모 요약', ctx.rerunReport);
}
