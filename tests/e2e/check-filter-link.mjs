import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { observeApi } from './ci-handoff-screen.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

function readFilterScreen() {
  const scope = document.querySelector('select[aria-label="검사 범위"]');
  const status = document.querySelector('select[aria-label="검사 상태"]');
  const table = document.querySelector('#view table');
  if (!scope || !status || !table) return null;
  return { url: location.pathname + location.search, pr: document.querySelector('#pr-number').innerText,
    sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
    checkSummary: document.querySelector('#view-title + p')?.innerText ?? null,
    scope: scope.value, status: status.value, historyLength: history.length,
    rows: [...document.querySelectorAll('#view tbody tr')].map(row => [row.cells[0].firstElementChild.textContent,
      row.cells[1].querySelector('.badge').innerText]), empty: table.hidden,
    emptyMessage: table.hidden && !table.getClientRects().length ? table.parentElement.innerText.trim() : null };
}

async function selectByKeyboard(page, label, value) {
  const selector = 'select[aria-label="' + label + '"]';
  const tabs = await page.tabTo(selector);
  const index = await page.evaluate((s, v) => [...document.querySelector(s).options].findIndex(o => o.value === v), selector, value);
  assert.ok(index >= 0);
  const keys = ['Home', ...Array(index).fill('ArrowDown')];
  for (const key of keys) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : 40 });
    }
  }
  assert.equal(await page.evaluate(s => document.querySelector(s).value, selector), value);
  return { label, value, tabs, keys };
}

function recordRequests(page, origin) {
  const items = [];
  const observe = ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === origin) items.push([request.method, url.pathname + url.search]);
  };
  page.events.on('Network.requestWillBeSent', observe);
  return { items, stop: () => page.events.off('Network.requestWillBeSent', observe) };
}

export async function inspectFilterReset(stack, page, demo, phase) {
  const origin = stack.origin.frontend;
  const event = demo.rerunEvents[0];
  const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', service: 'backend', body: event, status: 201 });
  assert.equal(receipt.result, 'accepted');
  const board = await stack.board();
  const link = '/?pr=42&scope=required&status=environment_blocked';
  await page.viewport(390, 844);
  await page.send('Page.navigate', { url: origin + link });
  await page.waitFor(path => location.pathname + location.search === path && document.querySelector('#view table')?.hidden === true, link);
  const start = await page.evaluate(readFilterScreen);
  assert.deepEqual([start.sha, start.review, start.rows.length, board.history.length], [demo.pr.headSha, '검토 가능', 0, 9]);
  const log = recordRequests(page, origin);
  const api = () => log.items.filter(([, path]) => path.startsWith('/api/'));
  const actions = [];
  let existingTab;
  try {
    if (phase === 'before') {
      actions.push(await selectByKeyboard(page, '검사 상태', 'all'));
      const required = await page.evaluate(readFilterScreen);
      assert.equal(required.rows.length, 2);
      actions.push(await selectByKeyboard(page, '검사 범위', 'all'));
    } else {
      const tabs = await page.tabTo('#view button');
      const label = await page.evaluate(() => document.activeElement.textContent.trim());
      assert.match(label, /필터 해제|전체 검사 보기/);
      await page.key('Space');
      actions.push({ control: label, tabs, keys: ['Space'] });
      assert.ok(await page.evaluate(() => document.querySelector('#view').contains(document.activeElement)
        && document.activeElement.getClientRects().length > 0));
    }
    const cleared = await page.evaluate(readFilterScreen);
    assert.deepEqual([cleared.scope, cleared.status, cleared.url, cleared.historyLength], ['all', 'all', '/?pr=42', start.historyLength]);
    assert.deepEqual([cleared.pr, cleared.sha, cleared.review], [start.pr, start.sha, start.review]);
    assert.equal(cleared.rows.length, board.checks.length);
    assert.ok(cleared.rows.some(([id, state]) => id === 'checkout-flow' && state === '통과'));
    assert.ok(cleared.rows.some(([id, state]) => id === 'report-format' && state === '실패'));
    const filterRequests = api();
    assert.deepEqual(filterRequests, []);

    if (phase === 'before') {
      // 기존 탭을 다시 선택하는 한 번의 조작은 데이터를 새로 읽는 경로다.
      await page.send('Page.navigate', { url: origin + link });
      await page.waitFor(path => location.pathname + location.search === path && document.querySelector('#view table')?.hidden === true, link);
      log.items.length = 0;
      await page.click('#checks-nav');
      await page.waitFor(() => location.search === '?pr=42' && document.querySelectorAll('#view tbody tr').length === 7);
      existingTab = { actions: 1, requests: api() };
      assert.deepEqual(existingTab.requests, [['GET', '/api/prs'], ['GET', '/api/prs/42?include=checks']]);
    }
    return { phase, receipt, start, actions, cleared, filterRequests, existingTab, historyEvents: board.history.length };
  } finally {
    log.stop();
  }
}

export async function inspectFilterLink(stack, browser, demo, phase, output, verifyRequiredCount) {
  const sender = browser.page;
  const origin = stack.origin.frontend;
  await sender.waitFor(() => document.readyState === 'complete');
  const initial = await sender.waitFor(readFilterScreen);
  assert.equal(initial.rows.length, 7);
  const dir = join(stack.dir, 'recipient');
  await mkdir(dir);
  const recipient = new WindowsBrowser({ dir });
  const senderRequests = recordRequests(sender, origin);
  const profiles = { senderPid: browser.child.processHandle.pid };
  let observed;
  try {
    const keyboard = [await selectByKeyboard(sender, '검사 범위', 'required'),
      await selectByKeyboard(sender, '검사 상태', 'environment_blocked')];
    const selected = await sender.evaluate(readFilterScreen);
    assert.deepEqual(selected.rows, [['checkout-flow', '환경 차단']]);
    assert.deepEqual([selected.pr, selected.sha, selected.review, selected.historyLength],
      ['PR #42', demo.pr.headSha, '검토 보류', initial.historyLength]);
    const shared = new URL(selected.url, origin);
    if (phase === 'after') assert.deepEqual(['pr', 'scope', 'status'].map(k => shared.searchParams.get(k)),
      ['42', 'required', 'environment_blocked']);
    else assert.equal(shared.searchParams.has('scope') || shared.searchParams.has('status'), false);

    if (phase === 'after') await sender.capture(join(output, 'windows-sender-selected.png'));
    const filterRequests = senderRequests.items.slice();
    assert.deepEqual(filterRequests, []);
    const version = await recipient.open();
    profiles.recipientPid = recipient.child.processHandle.pid;
    assert.notEqual(profiles.senderPid, profiles.recipientPid);
    assert.match(version.browser, /^Chrome\//);
    profiles.senderDirectory = relative(stack.dir, await realpath(join(stack.dir, 'browser-profile')));
    profiles.recipientDirectory = relative(stack.dir, await realpath(join(dir, 'browser-profile')));
    assert.notEqual(profiles.senderDirectory.toLowerCase(), profiles.recipientDirectory.toLowerCase());
    const page = recipient.page;
    await page.viewport(390, 844);
    const recipientRequests = recordRequests(page, origin);
    const received = await observeApi(page, origin);
    await page.send('Page.navigate', { url: shared.href });
    const opened = await page.waitFor(readFilterScreen);
    assert.deepEqual([opened.pr, opened.sha, opened.review], ['PR #42', demo.pr.headSha, '검토 보류']);
    assert.deepEqual([opened.scope, opened.status, opened.rows], phase === 'after'
      ? [selected.scope, selected.status, selected.rows] : ['all', 'all', initial.rows]);
    assert.equal(opened.url, selected.url);
    const firstVisit = recipientRequests.items.splice(0);
    const { value: firstBoard } = await received('/api/prs/42');
    const event = demo.rerunEvents[0];
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', service: 'backend', body: event, status: 201 });
    assert.deepEqual(receipt, { schemaVersion: 1, eventId: event.eventId, result: 'accepted' });
    await page.send('Page.reload', { ignoreCache: true });
    await page.waitFor(() => document.querySelector('#review-state')?.innerText === '검토 가능');
    const reloaded = await page.waitFor(readFilterScreen);
    assert.deepEqual([reloaded.scope, reloaded.status, reloaded.rows.length, reloaded.empty], phase === 'after'
      ? ['required', 'environment_blocked', 0, true] : ['all', 'all', 7, false]);
    assert.deepEqual([reloaded.url, reloaded.pr, reloaded.sha, reloaded.review], [opened.url, opened.pr, selected.sha, '검토 가능']);
    if (phase === 'after') {
      assert.ok(reloaded.emptyMessage, '현재 조건의 빈 목록 안내가 표시되어야 합니다.');
      await page.capture(join(output, 'windows-recipient-refreshed.png'), true);
    }
    const { value: refreshedBoard } = await received('/api/prs/42');
    if (verifyRequiredCount) {
      const expected = board => {
        const required = board.checks.filter(row => row.required);
        const passed = required.filter(row => row.status === 'passed').length;
        return `필수 검사 ${required.length}개 중 ${passed}개 통과 · 선택 검사 ${board.checks.length - required.length}개`;
      };
      for (const screen of [initial, selected, opened]) assert.equal(screen.checkSummary, expected(firstBoard));
      assert.equal(reloaded.checkSummary, expected(refreshedBoard));
    }
    const board = await stack.board();
    const checkout = board.checks.find(row => row.checkId === 'checkout-flow');
    assert.deepEqual([checkout.status, checkout.attempt, checkout.evidenceId, board.reviewState, board.history.length],
      ['passed', 2, event.evidenceId, 'reviewable', 9]);
    assert.deepEqual(board.history, [...demo.initialEvents, event]);
    assert.deepEqual(firstBoard.pr, demo.pr);
    assert.equal(firstBoard.reviewState, 'on_hold');
    const blocked = firstBoard.checks.find(row => row.checkId === checkout.checkId);
    assert.deepEqual([blocked.required, blocked.status, blocked.evidenceId], [true, 'environment_blocked', 'ev-checkout-blocked']);
    const { history, ...current } = board;
    if (phase === 'after') {
      assert.deepEqual(firstBoard.historyEventIds, demo.initialEvents.map(item => item.eventId));
      assert.deepEqual(refreshedBoard, { ...current, historyEventIds: history.map(item => item.eventId) });
    } else {
      assert.deepEqual(firstBoard.history, demo.initialEvents);
      assert.deepEqual(refreshedBoard, board);
    }
    const boardPath = phase === 'after' ? '/api/prs/42?include=checks' : '/api/prs/42';
    const expectedRequests = [['GET', '/api/prs'], ['GET', boardPath]];
    const isApi = ([, path]) => path.startsWith('/api/');
    const firstRequests = firstVisit.filter(isApi);
    const reloadRequests = recipientRequests.items.filter(isApi);
    assert.deepEqual(firstRequests, expectedRequests);
    assert.deepEqual(reloadRequests, expectedRequests);
    const browserWrites = [...senderRequests.items, ...firstVisit, ...recipientRequests.items]
      .filter(([method]) => !['GET', 'HEAD', 'OPTIONS'].includes(method));
    assert.deepEqual(browserWrites, []);
    recipientRequests.stop();
    observed = { phase, origin: 'synthetic local', profiles, keyboard, sharedAddress: shared.href,
      initialRows: initial.rows.length, initialCheckSummary: initial.checkSummary, initialHistoryLength: initial.historyLength,
      selected, opened, reloaded, senderRequests: filterRequests,
      recipientFirstRequests: firstRequests, recipientReloadRequests: reloadRequests, browserWrites,
      recipientBoards: { opened: firstBoard, reloaded: refreshedBoard },
      externalReceipt: receipt, latestEvidence: checkout.evidenceId, historySize: board.history.length };
  } finally {
    senderRequests.stop();
    const child = recipient.child;
    try { await recipient.close(); } catch (error) {
      if (error.message !== '브라우저 연결 종료' || !child || await child.closed !== 0) throw error;
    }
    if (child) profiles.recipientExit = await child.closed;
  }
  assert.equal(profiles.recipientExit, 0, '수신자의 Chrome 종료 코드');
  return observed;
}
