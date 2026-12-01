import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reportScreen, sourceDialog } from './ci-handoff-screen.mjs';
import { within } from './local-product.mjs';

export const boardPath = '/api/prs/50';
export const title = '대상 커밋 전환 · 로컬 합성 (synthetic local)';
const labels = { on_hold: '검토 보류', reviewable: '검토 가능', passed: '통과', failed: '실패' };
const utcText = time => time.replace('T', ' ').replace(/Z$/, ' UTC');
export const save = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');

function observation(key, headSha, checkId, attempt, time, status = 'passed') {
  const fields = { schemaVersion: 1, prNumber: 50, headSha, checkId, attempt, sequence: 1,
    observedAt: '2026-01-12T' + time + ':00Z', status };
  const id = 'ev-pr50-' + key;
  return { event: { ...fields, eventId: 'event-pr50-' + key, evidenceId: id },
    source: { ...fields, id, kind: 'check_result', executed: true, message: '로컬 합성 (synthetic local) · ' + key } };
}

export function fixture(a, b) {
  return {
    a: observation('a-contracts', a, 'contracts', 1, '10:00'),
    bFirst: observation('b-contracts', b, 'contracts', 1, '10:10'),
    lateA: observation('a-late-contracts', a, 'contracts', 2, '11:00'),
    bSecond: observation('b-unit', b, 'unit-tests', 1, '10:20'),
    bRerun: observation('b-rerun-unit', b, 'unit-tests', 2, '10:30', 'failed'),
  };
}

export async function publish(stack, pair) {
  await save(join(stack.evidence, pair.source.id + '.json'), pair.source);
  const receipt = await stack.request('/api/events', 'EventReceipt', { service: 'backend', method: 'POST', status: 201, body: pair.event });
  assert.deepEqual(receipt, { schemaVersion: 1, eventId: pair.event.eventId, result: 'accepted' });
  return receipt;
}

export async function navigate(page, url) {
  const loaded = new Promise(resolve => page.events.once('Page.loadEventFired', resolve));
  await page.send('Page.navigate', { url });
  await within(loaded, 7000, 'Chrome 문서 이동 시간 초과');
}

export async function inspectReport(page, api, pr, current, history, review, time) {
  const screen = await reportScreen(page);
  const { value: board } = await api(boardPath);
  const { value: detail, headers } = await api(boardPath + '/handoff');
  const report = detail.report;
  const reviewedAt = Object.entries(headers).find(([name]) => name.toLowerCase() === 'qa-reviewed-at')?.[1];
  const latest = new Map(current.map(({ source }) => [source.checkId, source]));
  const expected = pr.requiredChecks.map(checkId => {
    const source = latest.get(checkId);
    return { checkId, required: true, status: source?.status ?? 'not_run',
      reason: source ? 'observed' : 'missing_event', attempt: source?.attempt ?? null,
      evidenceId: source?.id ?? null, sourceUrl: source ? '/api/evidence/' + source.id : null };
  });
  assert.deepEqual(board.pr, pr);
  assert.deepEqual(board.history, history.map(item => item.event));
  assert.deepEqual(board.checks, expected);
  assert.deepEqual(detail.checks, expected);
  assert.equal(board.reviewState, review);
  const ids = current.map(item => item.source.id);
  const unverified = expected.filter(row => row.status === 'not_run').map(row => row.checkId);
  assert.deepEqual([report.prNumber, report.headSha, report.reviewState, report.scope, report.unverified,
    report.summaryMode, report.summary.evidenceIds], [50, pr.headSha, review, pr.requiredChecks, unverified, 'demo', ids]);
  assert.deepEqual(report.evidence, ids.map(id => ({ id, sourceUrl: '/api/evidence/' + id })));
  const links = ids.map(id => ({ id, text: id, href: '/api/evidence/' + id }));
  assert.deepEqual(screen.sources, links);
  assert.deepEqual(screen.citations, links);
  assert.deepEqual([screen.facts['대상 PR'], screen.facts['결과 기준 SHA'], screen.facts['검토 상태'],
    screen.facts['검사 범위'], screen.facts['미확인 검사'], screen.reviewedAt, screen.facts['판정 기준 시각']],
  ['#50', pr.headSha, labels[review], pr.requiredChecks.join(', '), unverified.join(', ') || '없음', reviewedAt, utcText(reviewedAt)]);
  if (time) {
    assert.deepEqual([board.reviewedAt, reviewedAt], [time, time]);
  } else {
    for (const stamp of [board.reviewedAt, reviewedAt]) {
      assert.ok(Date.parse(stamp) >= Date.parse(prEmptySince) && Date.parse(stamp) <= Date.now() + 1000, stamp);
    }
  }
  assert.ok(screen.summary.includes(pr.headSha) && screen.summary.includes(reviewedAt));
  const location = await page.evaluate(() => ({
    url: window.location.href,
    controls: [...document.querySelectorAll('#view a, #view button, #view select, #view input')].map(node => ({
      label: node.innerText, target: node.getAttribute('href'),
    })),
  }));
  return { ...location, sha: report.headSha, review, scope: report.scope, unverified, reviewedAt, boardTime: board.reviewedAt,
    generatedAt: report.generatedAt, sourceIds: ids, citations: screen.citations, summary: screen.summary,
    checks: board.checks, history: board.history.map(item => item.eventId) };
}

const prEmptySince = new Date().toISOString();

export async function openSource(page, api, selector, source) {
  await page.click(selector);
  const detail = await sourceDialog(page);
  const href = '/api/evidence/' + source.id;
  assert.deepEqual([detail.id, detail.href, detail.facts.PR, detail.facts.SHA, detail.facts['검사'],
    detail.facts['실제 실행'], detail.facts['관찰 결과'], detail.facts['관찰 시각'], detail.message],
  [source.id, href, '#50', source.headSha, source.checkId, '실행함', labels[source.status], utcText(source.observedAt), source.message]);
  const { value } = await api(href);
  assert.deepEqual(value, source);
  return { href, original: value };
}

export async function closeSource(page) {
  await page.key('Escape');
  await page.waitFor(() => !document.querySelector('dialog[open]'));
}
