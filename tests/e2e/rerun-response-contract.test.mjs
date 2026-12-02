import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadJson } from './local-product.mjs';
import { boardEventIds, matchFullBoard, readRerunContract, rerunRequest } from './rerun-response-contract.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const full = await loadJson(new URL('../../contracts/examples/board.json', import.meta.url));
const compact = await loadJson(new URL('../../contracts/examples/check-overview.json', import.meta.url));

test('재실행 주소와 응답 형식은 프론트와 백엔드 계약에서 각각 결정한다', async () => {
  const current = await readRerunContract(repo);
  assert.ok(current.preflight && current.checks && current.conditional);
  const path = '/api/demo/prs/42/rerun';
  assert.deepEqual(rerunRequest(42, current), { method: 'POST', path: path + '?include=checks', shape: 'CheckOverview' });
  assert.deepEqual(rerunRequest(42, { ...current, compact: false }), { method: 'POST', path: path + '?include=checks', shape: 'Board' });
  assert.deepEqual(rerunRequest(42, { ...current, query: false }), { method: 'POST', path, shape: 'Board' });
});

test('같은 상태의 보드와 개요에서 모든 SHA의 ID 순서와 검사 행을 대조한다', () => {
  assert.deepEqual(matchFullBoard(compact, full, 'CheckOverview'), boardEventIds(full, 'Board'));
  assert.deepEqual(matchFullBoard(full, full, 'Board'), boardEventIds(compact, 'CheckOverview'));
  for (const bad of [{ ...compact, historyEventIds: compact.historyEventIds.toReversed() },
    { ...compact, checks: [] }, { ...compact, history: full.history }]) {
    assert.throws(() => matchFullBoard(bad, full, 'CheckOverview'), assert.AssertionError);
  }
  assert.throws(() => matchFullBoard(full, full, 'CheckOverview'), assert.AssertionError);
  assert.throws(() => matchFullBoard(compact, full, 'Board'), assert.AssertionError);
  assert.throws(() => boardEventIds({ ...compact, historyEventIds: ['same', 'same'] }, 'CheckOverview'), assert.AssertionError);
});
