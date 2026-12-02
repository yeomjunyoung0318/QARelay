import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { loadJson } from './local-product.mjs';

export async function inspectSubmittedHistory(stack, page, mode) {
  const template = await loadJson(join(stack.evidence, 'ev-1bd52.json'));
  const results = [];
  for (const [index, [label, reason]] of [['clock', 'evidence_mismatch'], ['workflow', 'not_check_result']].entries()) {
    const sequence = index + 1;
    const id = 'ev-46-submitted-' + label;
    const observedAt = '2026-01-12T11:00:00.00000' + sequence + 'Z';
    const raw = { ...template, id, attempt: 2, sequence, status: 'passed', executed: true,
      kind: label === 'clock' ? 'check_result' : 'workflow_result',
      observedAt: label === 'clock' ? '2026-01-12T11:00:00Z' : observedAt };
    await writeFile(join(stack.evidence, id + '.json'), JSON.stringify(raw), { flag: 'wx' });
    const { id: evidenceId, executed, kind, message, ...fields } = raw;
    const event = { ...fields, observedAt, evidenceId, eventId: 'event-46-submitted-' + label };
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', body: event, status: 201 });
    assert.equal(receipt.result, 'accepted');
    const detail = await stack.request('/api/prs/46/handoff?include=checks', 'HandoffWithChecks');
    const row = detail.checks.find(item => item.checkId === raw.checkId);
    assert.deepEqual([row.status, row.reason, row.attempt, row.evidenceId, row.sourceUrl], ['unknown', reason, 2, null, null]);
    assert.equal(detail.report.reviewState, 'on_hold');
    assert.ok(detail.report.unverified.includes(raw.checkId));
    assert.ok(!detail.report.evidence.some(item => item.id === id));

    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=46&view=handoff' });
    const cell = await page.waitFor(check => {
      const row = [...document.querySelectorAll('#view tbody tr')].find(tr => tr.cells[0].textContent.includes(check));
      if (!row?.innerText.includes('미확인')) return false;
      const link = [...row.querySelectorAll('a')].find(a => new URL(a.href).searchParams.get('view') === 'history');
      return { rowText: row.innerText, directHistory: link?.getAttribute('href') ?? null,
        directEvidence: row.querySelector('a[data-evidence-id]')?.getAttribute('href') ?? null };
    }, raw.checkId);
    assert.equal(cell.directEvidence, null);
    assert.equal(Boolean(cell.directHistory), mode === 'after');
    const sourceRequests = [];
    const observe = ({ request }) => {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/api/evidence/') || request.method === 'POST') sourceRequests.push([request.method, path]);
    };
    page.events.on('Network.requestWillBeSent', observe);
    try {
      if (cell.directHistory) await page.click('#view a[href=' + JSON.stringify(cell.directHistory) + ']');
      else await page.click('#history-nav');
      const selector = '#view a[data-evidence-id="' + id + '"]';
      await page.waitFor(s => document.querySelector(s)?.getClientRects().length > 0, selector);
      const history = await page.evaluate(s => {
        const link = document.querySelector(s);
        const group = link.closest('details');
        return { url: location.pathname + location.search + location.hash, group: group.querySelector('summary').textContent,
          groupsOnPage: document.querySelectorAll('#view details').length, eventText: link.closest('li').innerText,
          focusInTargetGroup: group.contains(document.activeElement) };
      }, selector);
      assert.ok(history.eventText.includes(event.eventId) && history.eventText.includes(observedAt.replace('T', ' ').replace('Z', ' UTC')));
      if (mode === 'after') assert.equal(history.focusInTargetGroup, true);
      assert.deepEqual(sourceRequests, []);
      await page.click(selector);
      const source = await sourceDialog(page);
      assert.equal(source.id, id);
      assert.deepEqual([source.facts.PR, source.facts.SHA, source.facts['원본 종류'], source.facts['관찰 결과']],
        ['#46', raw.headSha, label === 'clock' ? '개별 검사' : '상위 작업', '통과']);
      assert.deepEqual(sourceRequests, [['GET', '/api/evidence/' + id]]);
      results.push({ reason, ...cell, history, submittedId: id, submittedUtc: raw.observedAt, eventUtc: observedAt,
        originalKind: source.facts['원본 종류'], review: detail.report.reviewState, includedInReportEvidence: false, sourceRequests });
      await page.key('Escape');
    } finally { page.events.off('Network.requestWillBeSent', observe); }
  }
  return results;
}

export async function inspectLongSubmittedHistory(stack, page, phase, output) {
  const template = await loadJson(join(stack.evidence, 'ev-1bd52.json'));
  const count = 120;
  for (let sequence = 1; sequence <= count; sequence++) {
    const final = sequence === count;
    const id = 'ev-46-sequence-' + sequence;
    const source = { ...template, id, attempt: 2, sequence, status: final ? 'passed' : 'pending',
      kind: final ? 'workflow_result' : 'check_result', executed: final ? true : null,
      observedAt: new Date(Date.UTC(2026, 0, 12, 11, 0, sequence)).toISOString() };
    await writeFile(join(stack.evidence, id + '.json'), JSON.stringify(source), { flag: 'wx' });
    const { executed, kind, message, id: evidenceId, ...observation } = source;
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', status: 201,
      body: { ...observation, evidenceId, eventId: 'event-46-sequence-' + sequence } });
    assert.equal(receipt.result, 'accepted');
  }
  const report = await stack.request('/api/prs/46/handoff?include=checks', 'HandoffWithChecks');
  const check = report.checks.find(row => row.checkId === template.checkId);
  assert.deepEqual([report.report.reviewState, check.status, check.reason, check.evidenceId],
    ['on_hold', 'unknown', 'not_check_result', null]);
  assert.ok(report.report.evidence.every(source => !source.id.startsWith('ev-46-sequence-')));

  const calls = [];
  const log = ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) calls.push([request.method, url.pathname + url.search]);
  };
  page.events.on('Network.requestWillBeSent', log);
  try {
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=46&view=handoff' });
    const toHistory = '#view tbody a[href*="checkId=checkout-flow"]';
    const href = await page.waitFor(s => document.querySelector(s)?.getAttribute('href'), toHistory);
    const address = new URL(href, stack.origin.frontend);
    assert.deepEqual(Object.fromEntries(address.searchParams), {
      pr: '46', view: 'history', headSha: template.headSha, checkId: template.checkId, attempt: '2',
    });
    await page.tabTo(toHistory);
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('#view details summary') === document.activeElement
      && document.querySelector('#view ol li'));
    const view = () => page.evaluate(() => ({
      sequences: [...document.querySelectorAll('#view ol li strong')].map(item => item.innerText),
      subtitle: document.querySelector('#view summary').innerText, height: document.documentElement.scrollHeight,
      viewport: innerWidth, width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      review: document.querySelector('#review-state').innerText, toggle: document.querySelector('#view details button')?.innerText ?? null,
    }));
    const initial = await view();
    const ranks = Array.from({ length: count }, (_, index) => '2차 · 순번 ' + (count - index));
    assert.deepEqual(initial.sequences, phase === 'after' ? ranks.slice(0, 5) : ranks);
    assert.ok(initial.subtitle.includes('120건'));
    assert.deepEqual([initial.viewport, initial.overflow, initial.review], [390, 0, '검토 보류']);
    await page.capture(join(output, 'submitted-history-390.png'));
    const navigation = [['GET', '/api/prs'], ['GET', '/api/prs/46/handoff?include=checks'], ['GET', '/api/prs'], ['GET', '/api/prs/46']];
    assert.deepEqual(calls, navigation);
    let collapsedCount;
    if (phase === 'after') {
      const toggle = '#view details button';
      await page.tabTo(toggle);
      await page.key('Space');
      assert.deepEqual((await view()).sequences, ranks);
      await page.key('Space');
      const collapsed = await view();
      assert.deepEqual(collapsed.sequences, ranks.slice(0, 5));
      collapsedCount = collapsed.sequences.length;
      assert.equal(await page.evaluate(s => document.activeElement.matches(s)
        && document.activeElement.getAttribute('aria-expanded') === 'false', toggle), true);
      await page.key('Space');
    }
    assert.deepEqual(calls, navigation);
    const earliest = 'ev-46-sequence-1';
    await page.click('#view a[data-evidence-id="' + earliest + '"]');
    const first = await sourceDialog(page);
    assert.deepEqual([first.id, first.facts.PR, first.facts.SHA, first.facts['시도 · 순번']],
      [earliest, '#46', template.headSha, '2차 · 순번 1']);
    await page.key('Escape');
    await page.waitFor(id => !document.querySelector('dialog').open && document.activeElement.dataset.evidenceId === id, earliest);
    assert.deepEqual(calls, [...navigation, ['GET', '/api/evidence/' + earliest]]);
    return { phase, accepted: count, href, initial, collapsedCount, original: first, requests: calls,
      verify: { passed: 1, failed: 0, skipped: 0, notRun: 0 } };
  } finally { page.events.off('Network.requestWillBeSent', log); }
}
