import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';
import { CheckRankFormatError, compareRanksDescending, reviveCheckRank } from '../src/check-rank.mjs';
import { checkOverviewFixture } from './fixture-backend.mjs';

const lower = '9007199254740992', higher = '9007199254740993';
const prPath = '/api/prs/42', checksPath = prPath + '?include=checks', reportPath = prPath + '/handoff?include=checks';
const historyUrl = '/?pr=42&view=history';

function rankBoards(initial, resources) {
  function submission(id, checkId, attempt, sequence, status, kind = 'check_result') {
    const event = { schemaVersion: 1, prNumber: 42, headSha: initial.pr.headSha, checkId, status,
      observedAt: initial.reviewedAt, attempt: JSON.rawJSON(attempt), sequence: JSON.rawJSON(sequence) };
    resources.set('/api/evidence/' + id, { ...event, id, kind, executed: status === 'passed', message: '합성 검사 제출' });
    return { ...event, eventId: 'event-' + id, evidenceId: id };
  }
  const pending = submission('ev-rank-pending', 'checkout-flow', '2', lower, 'pending');
  const passed = submission('ev-rank-passed', 'checkout-flow', '2', higher, 'passed');
  const earlier = submission('ev-rank-earlier', 'unit-tests', lower, '1', 'passed');
  const excluded = submission('ev-rank-workflow', 'unit-tests', higher, '1', 'passed', 'workflow_result');
  const ready = { ...initial, reviewState: 'reviewable', history: [...initial.history, pending, passed],
    checks: initial.checks.map(row => row.checkId === passed.checkId ? { ...row, status: 'passed', reason: 'observed',
      attempt: 2, evidenceId: passed.evidenceId, sourceUrl: '/api/evidence/' + passed.evidenceId } : row) };
  const held = { ...ready, reviewState: 'on_hold', history: [...ready.history, earlier, excluded],
    checks: ready.checks.map(row => row.checkId === excluded.checkId ? { ...row, status: 'unknown', reason: 'not_check_result',
      attempt: excluded.attempt, evidenceId: null, sourceUrl: null } : row) };
  return { ready, held, pending, passed, earlier, excluded };
}

async function capture(page, name) {
  const directory = process.env.QA_HISTORY_RANKS_CAPTURE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
    document.querySelector('#view').scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await page.capture(join(directory, name));
}

export async function testHistoryRanks(t, { page, origin, resources, statuses, requests, posts, initial }) {
  const { ready, held, pending, passed, earlier, excluded } = rankBoards(initial, resources);
  const submitted = (checkId, attempt) => historyUrl + '&' + new URLSearchParams({ headSha: initial.pr.headSha, checkId, attempt });
  const unitTarget = submitted('unit-tests', higher);
  const targetLink = '#view tbody a[href="' + unitTarget + '"]';
  const sourceLink = event => '#view a[data-evidence-id="' + event.evidenceId + '"]';
  const historyGets = ['GET /api/prs', 'GET ' + prPath];
  const rerun = 'POST /api/demo/prs/42/rerun?include=checks';

  async function visit(path, selector, apiPath) {
    const start = requests.length;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    await page.send('Page.navigate', { url: origin + path });
    await page.waitFor(s => !!document.querySelector(s), selector);
    assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET ' + apiPath]);
  }
  async function rows(checkId) {
    return page.evaluate(id => {
      const group = [...document.querySelectorAll('#view details')].find(el => el.querySelector('summary').textContent.startsWith(id));
      return [...group.querySelectorAll('li')].map(el => [el.querySelector('strong').textContent,
        el.querySelector('.badge').textContent, el.querySelector('a').dataset.evidenceId]);
    }, checkId);
  }
  async function checkUnitRow() {
    assert.deepEqual(await page.evaluate(s => {
      const link = document.querySelector(s), row = link.closest('tr');
      return [row.cells[2].textContent, row.cells[1].querySelector('.badge').textContent,
        link.getAttribute('aria-label'), row.querySelectorAll('a[data-evidence-id]').length, document.querySelector('#review-state').textContent];
    }, targetLink), [higher + '차', '미확인', 'unit-tests ' + higher + '차 제출 이력 보기', 0, '검토 보류']);
  }

  await t.test('JSON 숫자 원문에서 안전한 정수, 큰 정수와 정수값 지수 표기를 검증', () => {
    const read = token => JSON.parse('{"attempt":' + token + '}', reviveCheckRank).attempt;
    assert.equal(read('10.0e-1'), 1);
    assert.equal(read('9007199254740991'), Number.MAX_SAFE_INTEGER);
    for (const token of [higher, '9007199254740993.0', '900719925474099300e-2', '9.007199254740993e15']) {
      assert.equal(read(token), higher);
    }
    const longest = '9'.repeat(310);
    assert.deepEqual([2, read(lower), 12, read(longest), read(higher)].toSorted(compareRanksDescending),
      [longest, higher, lower, 12, 2]);
    assert.equal(read('1e310'), '1' + '0'.repeat(310));
    assert.throws(() => read('1e400'), CheckRankFormatError);
    assert.equal(read('null'), null);
    for (const token of ['"2"', 'true', '0', '-4', '1.0000000000000001', higher + '.1']) {
      assert.throws(() => read(token), CheckRankFormatError);
    }
  });

  await t.test('전체 및 직행한 2차 이력에서 큰 순번 통과·진행 중을 구별하고 선택한 원본만 조회', async () => {
    resources.set(prPath, ready);
    const expected = [['2차 · 순번 ' + higher, '통과', passed.evidenceId], ['2차 · 순번 ' + lower, '진행 중', pending.evidenceId]];
    await page.viewport(390, 844);
    await visit(historyUrl, '#view details', prPath);
    assert.deepEqual((await rows('checkout-flow')).slice(0, 2), expected);
    assert.equal(await page.evaluate(() => document.querySelector('#review-state').textContent), '검토 가능');
    await visit(submitted('checkout-flow', '2'), '#view details[open]', prPath);
    assert.deepEqual(await rows('checkout-flow'), expected);
    assert.ok(await page.evaluate(() => document.activeElement.matches('#view summary') &&
      document.documentElement.clientWidth === document.documentElement.scrollWidth));
    await capture(page, 'sequences-390.png');
    const start = requests.length;
    await page.key('Tab');
    assert.ok(await page.evaluate(s => document.activeElement.matches(s), sourceLink(passed)));
    await page.key('Enter');
    const dialog = await sourceDialog(page);
    assert.deepEqual([dialog.id, dialog.facts['시도 · 순번'], dialog.facts['관찰 결과']], [passed.evidenceId, expected[0][0], '통과']);
    await page.key('Escape');
    assert.deepEqual(requests.slice(start), ['GET /api/evidence/' + passed.evidenceId]);
  });

  await t.test('검사 필터에서 재실행한 Board와 이전 서버 Board의 큰 시도가 같은 주소를 가리킴', async () => {
    resources.set(checksPath, checkOverviewFixture(ready));
    const path = '/?pr=42&scope=required';
    await visit(path, '#view tbody tr', checksPath);
    resources.set(prPath, held);
    resources.set(rerun, held);
    const start = requests.length;
    await page.click('#rerun');
    await page.waitFor(s => !!document.querySelector(s), targetLink);
    await checkUnitRow();
    assert.deepEqual(requests.slice(start), [rerun]);
    assert.deepEqual(posts, [{ type: 'application/json', body: JSON.stringify({ expectedHeadSha: initial.pr.headSha }) }]);
    assert.deepEqual(await page.evaluate(() => [location.search, document.querySelector('#view select').value,
      document.querySelector('#rerun-feedback').textContent]), ['?pr=42&scope=required', 'required',
      '이전 화면 이후 검사 이벤트 2건이 새로 보입니다. 현재 이력 12건입니다.']);
    for (const reply of [checkOverviewFixture(held), held]) {
      resources.set(checksPath, reply);
      await visit(path, targetLink, checksPath);
      await checkUnitRow();
    }
    const navStart = requests.length;
    await page.tabTo(targetLink);
    await page.key('Enter');
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    assert.deepEqual(await rows('unit-tests'), [[higher + '차 · 순번 1', '통과', excluded.evidenceId]]);
    assert.deepEqual(requests.slice(navStart), historyGets);
  });

  await t.test('상세 보고서에서 제외된 상위 작업의 큰 시도만 열고 HTTP 503 뒤 같은 원본을 한 번 재조회', async () => {
    const report = { schemaVersion: 1, prNumber: 42, headSha: held.pr.headSha, generatedAt: held.reviewedAt,
      reviewState: held.reviewState, scope: held.checks.map(row => row.checkId), unverified: ['unit-tests'],
      evidence: held.checks.filter(row => row.evidenceId).map(row => ({ id: row.evidenceId, sourceUrl: row.sourceUrl })),
      summaryMode: 'unavailable', summary: null };
    const checks = held.checks.map(row => row.checkId === 'unit-tests' ? { ...row, attempt: JSON.rawJSON('9.007199254740993e15') } : row);
    resources.set(reportPath, { schemaVersion: 1, report, checks });
    await visit('/?pr=42&view=handoff', targetLink, reportPath);
    await checkUnitRow();
    assert.equal(await page.evaluate(s => document.querySelectorAll(s).length, sourceLink(excluded)), 0);
    await page.viewport(320, 800);
    const start = requests.length;
    await page.tabTo(targetLink);
    await page.key('Enter');
    await page.waitFor(() => document.activeElement.matches('#view details[open] summary'));
    assert.deepEqual(await rows('unit-tests'), [[higher + '차 · 순번 1', '통과', excluded.evidenceId]]);
    assert.deepEqual(await page.evaluate(() => [location.pathname + location.search, document.querySelectorAll('#view li').length,
      document.documentElement.scrollWidth - document.documentElement.clientWidth]), [unitTarget, 1, 0]);
    assert.deepEqual(requests.slice(start), historyGets);
    const path = '/api/evidence/' + excluded.evidenceId;
    statuses.set(path, 503);
    await page.key('Tab');
    await page.key('Enter');
    await page.waitFor(() => document.querySelector('dialog[open] #evidence-body p')?.textContent.includes('HTTP 503'));
    assert.deepEqual(requests.slice(start), [...historyGets, 'GET ' + path]);
    statuses.delete(path);
    await page.tabTo('dialog #evidence-body button');
    await page.key('Space');
    const dialog = await sourceDialog(page);
    assert.deepEqual([dialog.id, dialog.facts.PR, dialog.facts.SHA, dialog.facts['검사'], dialog.facts['시도 · 순번'],
      dialog.facts['원본 종류'], dialog.facts['관찰 결과'], dialog.href],
    [excluded.evidenceId, '#42', held.pr.headSha, 'unit-tests', higher + '차 · 순번 1', '상위 작업', '통과', path]);
    assert.equal(await page.evaluate(() => document.querySelector('#review-state').textContent), '검토 보류');
    await capture(page, 'submitted-original-320.png');
    await page.key('Escape');
    assert.deepEqual(requests.slice(start), [...historyGets, 'GET ' + path, 'GET ' + path]);
  });

  await t.test('전체 시도 순서, 인접한 두 직행 주소, 올바른 부재와 잘못된 주소 구분', async () => {
    await visit(historyUrl, '#view details', prPath);
    const expected = [[higher + '차 · 순번 1', '통과', excluded.evidenceId], [lower + '차 · 순번 1', '통과', earlier.evidenceId]];
    assert.deepEqual((await rows('unit-tests')).slice(0, 2), expected);
    for (const [index, attempt] of [higher, lower].entries()) {
      await visit(submitted('unit-tests', attempt), '#view details[open]', prPath);
      assert.deepEqual(await rows('unit-tests'), [expected[index]]);
    }
    const absent = '9007199254740994';
    async function expectEmpty(attempt, label) {
      await visit(submitted('unit-tests', attempt), '#view p[tabindex="-1"]', prPath);
      assert.deepEqual(await page.evaluate(() => [document.activeElement.textContent,
        document.querySelectorAll('#view li, #view [data-evidence-id]').length]), [label, 0]);
    }
    await expectEmpty(absent, 'unit-tests ' + absent + '차에 일치하는 제출이 없습니다.');
    for (const invalid of ['0', '0' + higher, higher + '.0', '9.007199254740993e15', ' ' + higher, '-1']) {
      await expectEmpty(invalid, '제출 이력의 대상을 확인할 수 없습니다.');
    }
  });

  await t.test('같은 큰 시도라도 이전 SHA·다른 PR·다른 검사의 제출을 분리', async () => {
    const previousSha = '1'.repeat(40);
    const previous = { ...excluded, headSha: previousSha, evidenceId: 'ev-rank-old-head', eventId: 'event-rank-old-head' };
    resources.set(prPath, { ...held, history: [...held.history, previous,
      { ...previous, prNumber: 43, evidenceId: 'ev-rank-other-pr', eventId: 'event-rank-other-pr' },
      { ...previous, checkId: 'checkout-flow', evidenceId: 'ev-rank-other-check', eventId: 'event-rank-other-check' }] });
    const target = historyUrl + '&' + new URLSearchParams({ headSha: previousSha, checkId: 'unit-tests', attempt: higher });
    await visit(target, '#view details[open]', prPath);
    assert.deepEqual(await rows('unit-tests'), [[higher + '차 · 순번 1', '통과', previous.evidenceId]]);
    assert.ok(await page.evaluate(sha => document.querySelector('#view p').textContent.includes('이전 SHA ' + sha), previousSha));
    await visit(unitTarget, '#view details[open]', prPath);
    assert.deepEqual(await rows('unit-tests'), [[higher + '차 · 순번 1', '통과', excluded.evidenceId]]);
  });

  await t.test('직접 적은 310자리 시도를 검사 행·직행 주소·제출 원본에서 그대로 확인', async () => {
    const attempt = '9'.repeat(310);
    const id = 'ev-rank-long';
    const event = { ...excluded, attempt: JSON.rawJSON(attempt), evidenceId: id, eventId: 'event-rank-long' };
    const board = { ...held, history: [...held.history, event], checks: held.checks.map(row =>
      row.checkId === event.checkId ? { ...row, attempt: event.attempt } : row) };
    const path = '/api/evidence/' + id;
    resources.set(path, { ...resources.get('/api/evidence/' + excluded.evidenceId), id, attempt: event.attempt });
    resources.set(prPath, board);
    resources.set(checksPath, checkOverviewFixture(board));
    const url = submitted(event.checkId, attempt);
    const link = '#view tbody a[href="' + url + '"]';
    await visit('/?pr=42', link, checksPath);
    assert.equal(await page.evaluate(s => document.querySelector(s).closest('tr').cells[2].textContent, link), attempt + '차');
    await visit(url, '#view details[open]', prPath);
    assert.deepEqual(await rows(event.checkId), [[attempt + '차 · 순번 1', '통과', id]]);
    const start = requests.length;
    await page.click(sourceLink(event));
    const dialog = await sourceDialog(page);
    assert.deepEqual([dialog.id, dialog.facts['시도 · 순번'], dialog.href], [id, attempt + '차 · 순번 1', path]);
    await page.key('Escape');
    assert.deepEqual(requests.slice(start), ['GET ' + path]);
    resources.set(prPath, held);
  });

  await t.test('십진 표기를 확인할 수 없는 검사 응답은 오류를 표시하고 정상 응답으로 다시 열림', async () => {
    const overview = checkOverviewFixture(held);
    for (const attempt of [higher, JSON.rawJSON('1e400')]) {
      resources.set(checksPath, { ...overview, checks: overview.checks.map(row => ({ ...row, attempt })) });
      await visit('/?pr=42', '#page-status a', checksPath);
      assert.ok(await page.evaluate(() => document.querySelector('#board').hidden &&
        document.querySelector('#page-status').textContent.includes('검사 시도·순번의 정확한 십진 정수 표기를 확인할 수 없습니다.')));
    }
    resources.set(checksPath, overview);
    const start = requests.length;
    await page.click('#page-status a');
    await page.waitFor(s => !!document.querySelector(s), targetLink);
    await checkUnitRow();
    assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET ' + checksPath]);
  });
}
