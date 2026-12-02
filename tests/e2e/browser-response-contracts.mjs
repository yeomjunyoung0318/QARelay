import assert from 'node:assert/strict';
import { roundMs } from './local-product.mjs';

// 응답의 필드가 빠져도 검증 형식은 바뀌지 않는다. 두 기능은 서로 다른 커밋에서 추가됐다.
export function firstViewContracts(schema, prNumber) {
  const base = '/api/prs/' + prNumber;
  const compact = Object.hasOwn(schema.$defs, 'CheckOverview');
  const detailed = Object.hasOwn(schema.$defs, 'HandoffWithChecks');
  return {
    checks: { shape: compact ? 'CheckOverview' : 'Board', path: base + (compact ? '?include=checks' : '') },
    report: { shape: detailed ? 'HandoffWithChecks' : 'Handoff', path: base + '/handoff' + (detailed ? '?include=checks' : '') },
  };
}

export function chromeResponse(contract, { id, info }, { value, bytes }) {
  assert.ok(typeof id === 'string' && id.length > 0);
  assert.deepEqual([info.method, info.path, info.status, info.terminal], [contract.method ?? 'GET', contract.path, 200, 'loadingFinished']);
  return { group: 'product', service: 'frontend', client: 'chrome', requestId: id,
    method: info.method, path: info.path, status: info.status, ms: roundMs(info.terminalMs - info.requestMs),
    bytes: bytes.length, sha256: info.sha256, shape: contract.shape, body: value };
}

export function firstBrowserResponses(trace, contracts) {
  const rows = trace.filter(row => row.client === 'chrome' && row.action !== 'rerun');
  assert.deepEqual(rows.map(row => [row.method, row.path, row.status, row.shape]),
    [contracts.checks, contracts.report].map(({ path, shape }) => ['GET', path, 200, shape]));
  assert.ok(rows.every(row => typeof row.requestId === 'string' && row.requestId.length > 0));
  assert.equal(new Set(rows.map(row => row.requestId)).size, 2);
  return rows;
}
