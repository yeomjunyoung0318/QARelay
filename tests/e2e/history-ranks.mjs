import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { loadJson } from './local-product.mjs';

const lower = '9007199254740992';
const higher = '9007199254740993';

async function collect(stack, template, tag, attempt, sequence, status, kind = 'check_result') {
  const id = 'ev-rank-' + tag;
  const source = { ...template, id, kind, attempt: JSON.rawJSON(attempt), sequence: JSON.rawJSON(sequence),
    status, executed: status === 'passed', message: '합성 검사 순위 ' + tag };
  await writeFile(join(stack.evidence, id + '.json'), JSON.stringify(source), { flag: 'wx' });
  const { id: evidenceId, executed, message, kind: sourceKind, ...fields } = source;
  const body = { ...fields, evidenceId, eventId: 'event-rank-' + tag };
  const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', status: 201, body });
  assert.equal(receipt.result, 'accepted');
  return id;
}

async function readBoard(stack) {
  const response = await fetch(stack.origin.frontend + '/api/prs/42');
  assert.equal(response.status, 200);
  // 원본 HTTP의 정수 토큰을 그대로 읽어 화면의 반올림과 독립적으로 대조한다.
  return JSON.parse(await response.text(), (key, value, ctx) =>
    ['attempt', 'sequence'].includes(key) && typeof value === 'number' ? ctx.source : value);
}

async function historyRows(page, origin, path, checkId) {
  await page.send('Page.navigate', { url: origin + path });
  return page.waitFor((path, check) => {
    if (location.pathname + location.search !== path) return false;
    const group = [...document.querySelectorAll('#view details')].find(d => d.querySelector('summary').textContent.startsWith(check));
    if (!group) return false;
    return [...group.querySelectorAll('li')].map(row => ({ id: row.querySelector('[data-evidence-id]')?.dataset.evidenceId,
      rank: row.querySelector('strong').textContent, status: row.querySelector('.badge').textContent }));
  }, path, checkId);
}

export async function inspectHistoryRanks(stack, page, mode) {
  const checkout = await loadJson(join(stack.evidence, 'ev-checkout-blocked.json'));
  const unit = await loadJson(join(stack.evidence, 'ev-unit.json'));
  const origin = stack.origin.frontend;
  const paths = [];
  const selectedGets = [];
  async function openSelectedSource(id) {
    const start = paths.length;
    await page.click('#view a[data-evidence-id="' + id + '"]');
    const dialog = await sourceDialog(page);
    const reads = paths.slice(start).filter(row => row.path.startsWith('/api/evidence/'));
    assert.deepEqual(reads, [{ method: 'GET', path: '/api/evidence/' + id }]);
    selectedGets.push(reads[0].path);
    return dialog;
  }
  page.events.on('Network.requestWillBeSent', ({ request }) => {
    const url = new URL(request.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) paths.push({ method: request.method, path: url.pathname + url.search });
  });
  await page.send('Network.enable');
  const pending = await collect(stack, checkout, 'seq-pending', '2', lower, 'pending');
  const passed = await collect(stack, checkout, 'seq-passed', '2', higher, 'passed');
  const ready = await readBoard(stack);
  assert.equal(ready.reviewState, 'reviewable');
  assert.equal(ready.checks.find(row => row.checkId === checkout.checkId).evidenceId, passed);
  const sequenceWire = ready.history.filter(row => [pending, passed].includes(row.evidenceId)).map(row => row.sequence);
  assert.deepEqual(sequenceWire, [lower, higher]);
  const base = '/?pr=42&view=history';
  const filtered = base + '&' + new URLSearchParams({ headSha: checkout.headSha, checkId: checkout.checkId, attempt: '2' });
  const fullRows = (await historyRows(page, origin, base, checkout.checkId)).slice(0, 2);
  const attemptRows = await historyRows(page, origin, filtered, checkout.checkId);
  const expectedRows = mode === 'before'
    ? [{ id: pending, rank: '2차 · 순번 ' + lower, status: '진행 중' }, { id: passed, rank: '2차 · 순번 ' + lower, status: '통과' }]
    : [{ id: passed, rank: '2차 · 순번 ' + higher, status: '통과' }, { id: pending, rank: '2차 · 순번 ' + lower, status: '진행 중' }];
  assert.deepEqual(fullRows, expectedRows);
  assert.deepEqual(attemptRows, expectedRows);
  const dialog = await openSelectedSource(passed);
  assert.deepEqual([dialog.id, dialog.facts['시도 · 순번'], dialog.facts['관찰 결과']], [passed, '2차 · 순번 ' + higher, '통과']);
  await page.key('Escape');

  const earlier = await collect(stack, unit, 'attempt-earlier', lower, '1', 'passed');
  const excluded = await collect(stack, unit, 'attempt-latest', higher, '1', 'passed', 'workflow_result');
  const held = await readBoard(stack);
  const latest = held.checks.find(row => row.checkId === unit.checkId);
  assert.deepEqual([held.reviewState, latest.status, latest.reason, latest.attempt, latest.evidenceId],
    ['on_hold', 'unknown', 'not_check_result', higher, null]);
  assert.equal(held.history.length, 12);
  const unitRows = (await historyRows(page, origin, base, unit.checkId)).slice(0, 2);
  assert.deepEqual(unitRows.map(row => row.id), mode === 'before' ? [earlier, excluded] : [excluded, earlier]);
  assert.deepEqual(unitRows.map(row => row.rank), [mode === 'before' ? lower : higher, lower].map(rank => rank + '차 · 순번 1'));

  const views = {};
  for (const view of ['checks', 'handoff']) {
    const path = view === 'checks' ? '/?pr=42' : '/?pr=42&view=handoff';
    await page.send('Page.navigate', { url: origin + path });
    const cell = await page.waitFor((path, check) => {
      if (location.pathname + location.search !== path) return false;
      const row = [...document.querySelectorAll('#view tbody tr')].find(tr => tr.cells[0].textContent.includes(check));
      if (!row?.innerText.includes('미확인')) return false;
      return { rank: row.cells[2].innerText, target: row.cells[3].querySelector('a')?.getAttribute('href') ?? null,
        review: document.querySelector('#review-state').innerText };
    }, path, unit.checkId);
    assert.equal(cell.rank, (mode === 'before' ? lower : higher) + '차');
    assert.equal(cell.review, '검토 보류');
    assert.equal(cell.target ? new URL(cell.target, origin).searchParams.get('attempt') : null, mode === 'before' ? null : higher);
    views[view] = cell;
  }
  let selected = null;
  let selectedKind = null;
  if (mode === 'after') {
    await page.click('#view a[href=' + JSON.stringify(views.handoff.target) + ']');
    const selector = '#view a[data-evidence-id="' + excluded + '"]';
    await page.waitFor(s => document.querySelector(s)?.getClientRects().length && document.querySelectorAll('#view details li').length === 1, selector);
    const item = await openSelectedSource(excluded);
    assert.deepEqual([item.id, item.facts['시도 · 순번'], item.facts['원본 종류']], [excluded, higher + '차 · 순번 1', '상위 작업']);
    selected = item.id;
    selectedKind = item.facts['원본 종류'];
  }
  const originalGets = paths.filter(row => row.path.startsWith('/api/evidence/')).map(row => row.path);
  assert.deepEqual(originalGets, (mode === 'before' ? [passed] : [passed, excluded]).map(id => '/api/evidence/' + id));
  assert.deepEqual(originalGets, selectedGets);
  assert.ok(paths.every(row => row.method === 'GET'));
  return { mode, pr: 42, headSha: checkout.headSha, firstReview: ready.reviewState, sequenceWire, fullRows, attemptRows,
    selectedSequence: dialog.facts['시도 · 순번'], finalReview: held.reviewState, historyCount: held.history.length,
    authoritativeAttempt: latest, unitRows, views, selected, selectedKind, originalGets, selectedGets,
    automaticOriginalGets: originalGets.length - selectedGets.length, browserRequests: paths };
}
