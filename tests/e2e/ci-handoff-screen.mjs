// Chrome이 표시한 값과 실제로 받은 응답을 같은 탭에서 읽는다.
import assert from 'node:assert/strict';

export async function observeApi(page, origin) {
  const responses = [];
  page.events.on('Network.responseReceived', ({ requestId, response, type }) => {
    const url = new URL(response.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      responses.push({ requestId, path: url.pathname, type, status: response.status, headers: response.headers });
    }
  });
  await page.send('Network.enable');
  return async (path, type = 'Fetch') => {
    const response = responses.findLast(item => item.path === path && item.type === type);
    assert.ok(response, 'Chrome 수신 기록에 없음 ' + path);
    assert.equal(response.status, 200);
    const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId: response.requestId });
    return { value: JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body),
      headers: response.headers };
  };
}

export async function checksScreen(page, review) {
  return page.waitFor(label => {
    const row = document.querySelector('tbody tr');
    if (!row?.getClientRects().length || document.querySelector('#pr-number').innerText !== 'PR #44'
        || document.querySelector('#review-state').innerText !== label) return false;
    return { selected: document.querySelector('#pr-links [aria-current="true"]').innerText,
      queue: [...document.querySelectorAll('#pr-links a > span:first-child')].map(node => node.innerText),
      title: document.querySelector('#pr-title').innerText, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').innerText, observedAt: document.querySelector('#reviewed-at').dateTime,
      rows: document.querySelectorAll('tbody tr').length, check: row.cells[0].firstElementChild.textContent,
      requirement: row.cells[0].lastElementChild.textContent, result: row.cells[1].querySelector('.badge').innerText,
      attempt: row.cells[2].innerText, source: row.cells[3].innerText,
      navigation: performance.getEntriesByType('navigation')[0].type };
  }, review);
}

export async function reportScreen(page) {
  return page.waitFor(() => {
    const [basis, summary] = document.querySelectorAll('#view section');
    const citations = summary?.querySelector('h4:last-of-type + :is(ul, p)');
    if (!citations?.getClientRects().length || summary.querySelector('h3').innerText !== '데모 요약') return false;
    const links = section => [...section.querySelectorAll('a[data-evidence-id]')].map(a => ({
      id: a.dataset.evidenceId, text: a.innerText, href: a.getAttribute('href'),
    }));
    return { facts: Object.fromEntries([...basis.querySelectorAll('dt')].map(dt => [dt.innerText, dt.nextElementSibling.textContent])),
      summary: summary.querySelector('p').innerText, mode: summary.querySelector('h3').innerText,
      reviewedAt: document.querySelector('#reviewed-at').dateTime,
      sources: links(basis), citations: links(citations) };
  });
}

export async function sourceDialog(page) {
  return page.waitFor(() => {
    const body = document.querySelector('dialog[open] #evidence-body');
    const message = body?.querySelector('.evidence-message');
    if (!message?.getClientRects().length) return false;
    const raw = body.querySelector('a');
    return { id: body.querySelector('p').textContent, message: message.innerText,
      facts: Object.fromEntries([...body.querySelectorAll('dt')].map(dt => [dt.innerText, dt.nextElementSibling.textContent])),
      action: raw.innerText, href: raw.getAttribute('href') };
  });
}

export async function visibleOriginal(page, path) {
  return page.waitFor(expected => {
    const pre = document.querySelector('pre');
    if (location.pathname !== expected || !pre?.getClientRects().length) return false;
    return { path: location.pathname, value: JSON.parse(pre.textContent) };
  }, path);
}
