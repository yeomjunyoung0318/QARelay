import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadJson } from './local-product.mjs';

// 검사 GET과 재실행 POST는 다른 시점에 추가됐다. 비교 기준은 실행하는 두 커밋의 공개 계약이다.
const compactPost = 'POST /api/demo/prs/{number}/rerun?include=checks';
export async function readRerunContract(source, backend = source) {
  const doc = dir => readFile(join(dir, 'contracts/README.md'), 'utf8');
  const frontendDoc = await doc(source);
  const backendDoc = backend === source ? frontendDoc : await doc(backend);
  const schema = dir => loadJson(join(dir, 'contracts/v1.schema.json'));
  const front = (await schema(source)).$defs;
  const back = backend === source ? front : (await schema(backend)).$defs;
  const checks = Object.hasOwn(back, 'CheckOverview');
  return { query: frontendDoc.includes(compactPost), compact: backendDoc.includes(compactPost),
    preflight: frontendDoc.includes('보고서의 첫 재실행에서 비교 기준이 필요하면 `GET /api/prs/{number}?include=checks`'),
    checks, checkView: checks && Object.hasOwn(front, 'CheckOverview'), conditional: Object.hasOwn(back, 'DemoRerunRequest') };
}

export function rerunRequest(number, contract) {
  return { method: 'POST', path: '/api/demo/prs/' + number + '/rerun' + (contract.query ? '?include=checks' : ''),
    shape: contract.query && contract.compact ? 'CheckOverview' : 'Board' };
}

export function boardEventIds(value, shape) {
  const compact = shape === 'CheckOverview';
  assert.equal(Object.hasOwn(value, 'historyEventIds'), compact, shape);
  assert.equal(Object.hasOwn(value, 'history'), !compact, shape);
  const ids = compact ? value.historyEventIds : value.history.map(event => event.eventId);
  assert.ok(Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0));
  assert.equal(new Set(ids).size, ids.length);
  return ids;
}

export function matchFullBoard(value, board, shape) {
  const { history, ...current } = board;
  const ids = history.map(event => event.eventId);
  assert.deepEqual(value, shape === 'CheckOverview' ? { ...current, historyEventIds: ids } : board, shape);
  return ids;
}
