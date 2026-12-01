import assert from 'node:assert/strict';

const titles = { checks: '대상 커밋의 검사', history: '재실행 이력', handoff: '인수인계 보고서' };

function ready(number) {
  if (document.querySelector('#pr-number')?.innerText !== 'PR #' + number) return false;
  const panel = document.querySelector('#view');
  return Boolean(panel?.querySelector('a[data-evidence-id]') && panel.querySelector('#view-title'));
}

async function snapshot(page, number) {
  await page.waitFor(ready, number);
  return page.evaluate(() => ({
    location: location.pathname + location.search,
    title: document.querySelector('#view-title').innerText,
    review: document.querySelector('#review-state').innerText,
    sources: [...new Set([...document.querySelectorAll('#view a[data-evidence-id]')].map(a => a.dataset.evidenceId))],
    resources: performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.startsWith('/api/'))
      .map(entry => ({ path: entry.name.slice(location.origin.length), decodedBytes: entry.decodedBodySize })),
  }));
}

export async function inspectViewSwitch(page, origin, view, width, from, to, mode, checksQuery) {
  await page.viewport(width, 850);
  const url = origin + '/?pr=' + from + (view === 'checks' ? '' : '&view=' + view);
  await page.send('Page.navigate', { url });
  await page.waitFor((number, title) => document.querySelector('#pr-number')?.innerText === 'PR #' + number
    && document.querySelector('#view-title')?.innerText === title && document.querySelector('#view a[data-evidence-id]'),
  from, titles[view]);
  const requests = [];
  const onRequest = ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) requests.push([request.method, url.pathname + url.search]);
  };
  page.events.on('Network.requestWillBeSent', onRequest);
  try {
    if (width === 320) {
      await page.tabTo('#pr-select');
      for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent',
        { type, key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
    } else {
      await page.click('#pr-links a[href^="/?pr=' + to + '"]');
    }
    const first = await snapshot(page, to);
    const direct = first.title === titles[view];
    let final = first;
    if (!direct) {
      await page.click('#' + view + '-nav');
      await page.waitFor(title => document.querySelector('#view-title')?.innerText === title && document.querySelector('#view a[data-evidence-id]'), titles[view]);
      final = await snapshot(page, to);
    }
    assert.equal(final.title, titles[view]);
    assert.equal(final.review, to === 42 ? '검토 보류' : '검토 가능');
    const ids = to === 42 ? ['ev-unit', 'ev-checkout-blocked'] : ['ev-pr43-checkout-passed'];
    assert.ok(ids.every(id => final.sources.includes(id)));
    assert.ok(final.sources.every(id => to === 42 ? !id.startsWith('ev-pr43-') : ids.includes(id)));
    const board = '/api/prs/' + to;
    const listAndBoard = [['GET', '/api/prs'], ['GET', board + checksQuery]];
    const routes = { checks: board + checksQuery, history: board, handoff: board + '/handoff?include=checks' };
    const directRoute = [['GET', '/api/prs'], ['GET', routes[view]]];
    const expectedDirect = mode === 'after' || view === 'checks';
    assert.equal(direct, expectedDirect);
    assert.deepEqual(requests, expectedDirect ? directRoute : [...listAndBoard, ...directRoute]);
    return { from, to, width, view, direct, extraTabClicks: direct ? 0 : 1, first, final, requests };
  } finally {
    page.events.off('Network.requestWillBeSent', onRequest);
  }
}
