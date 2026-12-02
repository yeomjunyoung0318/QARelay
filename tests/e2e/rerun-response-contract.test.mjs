import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadJson } from './local-product.mjs';
import { boardEventIds, checkRerunBody, matchFullBoard, readRerunContract, rerunRequest } from './rerun-response-contract.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const full = await loadJson(new URL('../../contracts/examples/board.json', import.meta.url));
const compact = await loadJson(new URL('../../contracts/examples/check-overview.json', import.meta.url));

test('인수 모드별 정확한 URL과 응답 형태를 고정하고 이전 기본 명령의 관찰도 대조한다', async () => {
  const current = await readRerunContract(repo);
  const path = '/api/demo/prs/42/rerun';
  const query = path + '?include=checks';
  for (const [mode, url, shape] of [['before', path, 'Board'], ['after', query, 'CheckOverview'], ['previous-server', query, 'Board']]) {
    const contract = { ...current, mode };
    assert.deepEqual(rerunRequest(42, contract, url), { method: 'POST', path: url, shape });
    assert.throws(() => rerunRequest(42, contract, url === path ? query : path), assert.AssertionError);
  }
  assert.equal(rerunRequest(42, current, path).shape, 'Board');
  assert.equal(rerunRequest(42, current, query).shape, 'CheckOverview');
  for (const other of [query + '&include=checks', path + '?include=other', '/api/demo/prs/43/rerun']) {
    assert.throws(() => rerunRequest(42, current, other), assert.AssertionError);
  }
});

test('이전 프론트의 본문 생략과 이전 백엔드의 조건부 요청 미지원은 서로 독립적이다', async () => {
  const older = await mkdtemp(join(tmpdir(), 'qa-relay-rerun-contract-'));
  const folder = join(older, 'contracts');
  const schema = join(folder, 'v1.schema.json');
  await mkdir(folder);
  try {
    await writeFile(schema, JSON.stringify({ $defs: {} }));
    const oldFront = await readRerunContract(older, repo);
    const oldBack = await readRerunContract(repo, older);
    const sha = full.pr.headSha;
    const body = JSON.stringify({ expectedHeadSha: sha });
    assert.deepEqual([oldFront.frontendConditional, oldFront.backendConditional], [false, true]);
    assert.deepEqual([oldBack.frontendConditional, oldBack.backendConditional], [true, false]);
    assert.equal(checkRerunBody(undefined, sha, oldFront), undefined);
    assert.throws(() => checkRerunBody(body, sha, oldFront), assert.AssertionError);
    assert.deepEqual(checkRerunBody(body, sha, oldBack), { expectedHeadSha: sha });
    assert.throws(() => checkRerunBody(undefined, sha, oldBack), assert.AssertionError);
  } finally {
    await rm(schema, { force: true });
    await rmdir(folder);
    await rmdir(older);
  }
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
