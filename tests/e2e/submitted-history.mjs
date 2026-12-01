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
