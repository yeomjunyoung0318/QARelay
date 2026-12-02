import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadJson } from './local-product.mjs';

export async function readRerunContract(source, backend = source, mode) {
  if (mode !== undefined) assert.ok(['before', 'after', 'previous-server'].includes(mode), '재실행 응답 인수 모드');
  const schema = dir => loadJson(join(dir, 'contracts/v1.schema.json'));
  const front = (await schema(source)).$defs;
  const back = backend === source ? front : (await schema(backend)).$defs;
  const checks = Object.hasOwn(back, 'CheckOverview');
  return { mode, sameProduct: backend === source, frontendChecks: Object.hasOwn(front, 'CheckOverview'), backendChecks: checks,
    frontendConditional: Object.hasOwn(front, 'DemoRerunRequest'), backendConditional: Object.hasOwn(back, 'DemoRerunRequest') };
}

// RE-54 인수는 URL과 형식을 먼저 정한다. 여러 세대에서 쓰는 기존 명령은 관찰한 두 공개 주소만 허용한다.
export function rerunRequest(number, contract, observedPath) {
  const base = '/api/demo/prs/' + number + '/rerun';
  const qualified = base + '?include=checks';
  if (contract.mode === undefined) {
    assert.ok(observedPath === base || (contract.frontendChecks && observedPath === qualified), '재실행 주소 ' + observedPath);
  }
  const path = contract.mode === undefined ? observedPath : (contract.mode === 'before' ? base : qualified);
  assert.equal(observedPath, path);
  const compact = path === qualified && (contract.mode === 'after' || (contract.mode === undefined && contract.sameProduct));
  return { method: 'POST', path, shape: compact ? 'CheckOverview' : 'Board' };
}

export function checkRerunBody(body, sha, contract) {
  if (!contract.frontendConditional) {
    assert.equal(body ?? null, null, '이전 프론트의 재실행 요청 본문');
    return;
  }
  assert.equal(typeof body, 'string');
  const request = JSON.parse(body);
  assert.deepEqual(request, { expectedHeadSha: sha });
  return request;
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
