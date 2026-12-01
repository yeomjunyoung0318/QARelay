import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { WindowsBrowser } from './windows-browser.mjs';

function readFilterScreen() {
  const scope = document.querySelector('select[aria-label="검사 범위"]');
  const status = document.querySelector('select[aria-label="검사 상태"]');
  if (!scope || !status) return null;
  return { url: location.pathname + location.search, pr: document.querySelector('#pr-number').innerText,
    sha: document.querySelector('#head-sha').textContent, review: document.querySelector('#review-state').innerText,
    scope: scope.value, status: status.value, historyLength: history.length,
    rows: [...document.querySelectorAll('#view tbody tr')].map(row => [row.cells[0].firstElementChild.textContent,
      row.cells[1].querySelector('.badge').innerText]), empty: document.querySelector('#view table').hidden };
}

async function selectByKeyboard(page, label, value) {
  const selector = 'select[aria-label="' + label + '"]';
  await page.tabTo(selector);
  const index = await page.evaluate((s, v) => [...document.querySelector(s).options].findIndex(o => o.value === v), selector, value);
  assert.ok(index >= 0);
  for (const key of ['Home', ...Array(index).fill('ArrowDown')]) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'Home' ? 36 : 40 });
    }
  }
  assert.equal(await page.evaluate(s => document.querySelector(s).value, selector), value);
}

function recordApi(page, origin) {
  const items = [];
  const observe = ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) items.push([request.method, url.pathname + url.search]);
  };
  page.events.on('Network.requestWillBeSent', observe);
  return { items, stop: () => page.events.off('Network.requestWillBeSent', observe) };
}

export async function inspectFilterLink(stack, sender, demo, phase) {
  const origin = stack.origin.frontend;
  await sender.waitFor(readFilterScreen);
  const initial = await sender.evaluate(readFilterScreen);
  assert.equal(initial.rows.length, 7);
  const senderApi = recordApi(sender, origin);
  const dir = join(stack.dir, 'recipient');
  await mkdir(dir);
  const recipient = new WindowsBrowser({ dir });
  try {
    await selectByKeyboard(sender, '검사 범위', 'required');
    await selectByKeyboard(sender, '검사 상태', 'environment_blocked');
    const selected = await sender.evaluate(readFilterScreen);
    assert.deepEqual(selected.rows, [['checkout-flow', '환경 차단']]);
    assert.deepEqual([selected.pr, selected.sha, selected.historyLength], ['PR #42', demo.pr.headSha, initial.historyLength]);
    assert.deepEqual(senderApi.items, []);
    const shared = new URL(selected.url, origin);
    if (phase === 'after') assert.deepEqual(['pr', 'scope', 'status'].map(k => shared.searchParams.get(k)),
      ['42', 'required', 'environment_blocked']);
    else assert.equal(shared.searchParams.has('scope') || shared.searchParams.has('status'), false);

    await recipient.open();
    const page = recipient.page;
    await page.viewport(390, 844);
    const recipientApi = recordApi(page, origin);
    await page.send('Network.enable');
    await page.send('Page.navigate', { url: shared.href });
    const opened = await page.waitFor(readFilterScreen);
    assert.deepEqual([opened.pr, opened.sha, opened.review], ['PR #42', demo.pr.headSha, '검토 보류']);
    assert.deepEqual([opened.scope, opened.status, opened.rows], phase === 'after'
      ? [selected.scope, selected.status, selected.rows] : ['all', 'all', initial.rows]);
    const firstRequests = recipientApi.items.splice(0);
    const event = demo.rerunEvents[0];
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', service: 'backend', body: event, status: 201 });
    assert.equal(receipt.result, 'accepted');
    await page.send('Page.reload', { ignoreCache: true });
    await page.waitFor(() => document.querySelector('#review-state')?.innerText === '검토 가능');
    const reloaded = await page.waitFor(readFilterScreen);
    assert.deepEqual([reloaded.scope, reloaded.status, reloaded.rows.length, reloaded.empty], phase === 'after'
      ? ['required', 'environment_blocked', 0, true] : ['all', 'all', 7, false]);
    assert.equal(reloaded.sha, selected.sha);
    const board = await stack.board();
    const checkout = board.checks.find(row => row.checkId === 'checkout-flow');
    assert.deepEqual([checkout.status, checkout.attempt, board.reviewState, board.history.length], ['passed', 2, 'reviewable', 9]);
    const boardPath = phase === 'after' ? '/api/prs/42?include=checks' : '/api/prs/42';
    const expectedRequests = [['GET', '/api/prs'], ['GET', boardPath]];
    assert.deepEqual(firstRequests, expectedRequests);
    assert.deepEqual(recipientApi.items, expectedRequests);
    return { phase, initialRows: initial.rows.length, selected, opened, reloaded, senderRequests: senderApi.items,
      recipientFirstRequests: firstRequests, recipientReloadRequests: recipientApi.items,
      externalReceipt: receipt, latestEvidence: checkout.evidenceId, historySize: board.history.length };
  } finally {
    senderApi.stop();
    const child = recipient.child;
    try { await recipient.close(); } catch (error) {
      if (error.message !== '브라우저 연결 종료' || !child || await child.closed !== 0) throw error;
    }
  }
}
