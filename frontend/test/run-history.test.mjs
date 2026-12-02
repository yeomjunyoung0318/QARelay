import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalProduct } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { readFixtureRounds } from './fixture-backend.mjs';
import { testHistoryRanks } from './history-ranks-cases.mjs';

function historyBoard(number, title, sizes, prefix) {
  const pr = { number, title, headSha: '4'.repeat(40), requiredChecks: ['case-01', 'case-02'] };
  const history = [], checks = [];
  for (const [i, size] of sizes.entries()) {
    const checkId = 'case-' + String(i + 1).padStart(2, '0');
    for (let attempt = 1; attempt <= size; attempt++) {
      const tag = prefix + checkId + '-' + String(attempt).padStart(2, '0');
      const status = attempt === 1 ? 'failed' : i === 1 && attempt === size ? 'environment_blocked' : 'passed';
      history.push({
        schemaVersion: 1, prNumber: number, headSha: attempt <= Math.floor(size / 4) ? '3'.repeat(40) : pr.headSha,
        checkId, attempt, sequence: 1, status, eventId: 'event-' + tag, evidenceId: 'ev-' + tag,
        observedAt: new Date(Date.UTC(2026, 0, 12, 11, attempt, i + 1)).toISOString(),
      });
    }
    const latest = history.at(-1);
    checks.push({ checkId, required: i < 2, status: latest.status, reason: 'observed', attempt: latest.attempt,
      evidenceId: latest.evidenceId, sourceUrl: '/api/evidence/' + latest.evidenceId });
  }
  return { schemaVersion: 1, pr, reviewState: 'on_hold', reviewedAt: history.at(-1).observedAt, history, checks };
}

function historyState() {
  const groups = [...document.querySelectorAll('#view details')];
  const root = document.documentElement;
  return {
    total: document.querySelector('#view > p').textContent, review: document.querySelector('#review-state').textContent,
    rows: groups.map(group => group.querySelector('ol').childElementCount), open: groups.map(group => group.open),
    summaries: groups.map(group => group.querySelector('summary span').textContent),
    buttons: groups.map(group => group.querySelectorAll('button').length),
    viewport: innerWidth, width: root.clientWidth, scrollWidth: root.scrollWidth, height: root.scrollHeight,
  };
}

async function pressSpace(page) {
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  }
}

async function focusedToggle(page, selector, name, expanded) {
  const { root } = await page.send('DOM.getDocument');
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  const { nodes: [control] } = await page.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  assert.equal(control.role.value, 'button');
  assert.equal(control.name.value, name);
  assert.equal(control.properties.find(p => p.name === 'expanded')?.value.value, expanded);
  assert.ok(await page.evaluate(s => {
    const button = document.querySelector(s);
    return document.activeElement === button &&
      document.getElementById(button.getAttribute('aria-controls')) === button.closest('details').querySelector('ol');
  }, selector));
  return control.backendDOMNodeId;
}

test('Windows Chrome 검사별 재실행 이력', async t => {
  const { initial } = await readFixtureRounds();
  const empty = { ...initial, pr: { ...initial.pr, number: 44, title: '이력 없는 PR' }, history: [],
    checks: initial.checks.filter(check => check.required).map(check => ({
      ...check, status: 'not_run', reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null,
    })) };
  const long = historyBoard(45, '합성 회귀 이력', Array(12).fill(24), '');
  const boundary = historyBoard(46, '검사별 5건과 6건', [5, 6], 'edge-');
  boundary.history[0].evidenceId = 'e'.repeat(64);
  const six = boundary.history.filter(event => event.checkId === 'case-02');
  six[0].attempt = 99;
  Object.assign(six[1], { headSha: '1'.repeat(40), attempt: 20 });
  Object.assign(six[2], { attempt: 4, sequence: 2 });
  const boards = [initial, empty, long, boundary];
  const resources = new Map([['/api/prs', { schemaVersion: 1, prs: boards.map(board => board.pr) }]]);
  for (const board of boards) {
    resources.set('/api/prs/' + board.pr.number, board);
    for (const { evidenceId, eventId, ...observation } of board.history) {
      resources.set('/api/evidence/' + evidenceId, { ...observation, id: evidenceId, kind: 'check_result',
        executed: ['passed', 'failed'].includes(observation.status), message: '합성 보드 이력' });
    }
  }
  const requests = [], posts = [];
  const statuses = new Map();
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    let body = req.method === 'GET' && resources.get(req.url);
    if (req.method === 'POST' && req.url === '/api/demo/prs/42/rerun?include=checks') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      posts.push({ type: req.headers['content-type'], body: Buffer.concat(chunks).toString('utf8') });
      body = resources.get('POST ' + req.url);
    }
    if (body?.report) res.setHeader('QA-Reviewed-At', resources.get('/api/prs/' + body.report.prNumber).reviewedAt);
    res.writeHead(statuses.get(req.url) ?? (body ? 200 : 404), { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body || { schemaVersion: 1, error: '합성 자료 없음' }));
  });
  const parent = await realpath(tmpdir());
  const scratch = await mkdtemp(join(parent, 'qa-history-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  t.after(async () => {
    try { await browser.close(); }
    finally {
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise(resolve => upstream.close(resolve));
      await stack.close();
      assert.equal(dirname(await realpath(scratch)).toLowerCase(), parent.toLowerCase());
      await rm(scratch, { recursive: true, maxRetries: 4, retryDelay: 100 });
    }
  });
  await stack.prepare();
  upstream.listen(stack.ports.backend, '127.0.0.1');
  await once(upstream, 'listening');
  await stack.start('frontend');
  const environment = await browser.open();
  t.diagnostic(environment.browser + ' / ' + environment.platform);
  const page = browser.page;
  const first = '#view details:first-of-type', second = '#view details:nth-of-type(2)';
  const captureDir = process.env.QA_HISTORY_CAPTURE_DIR;
  if (captureDir) await mkdir(captureDir, { recursive: true });

  async function capture(name, anchor) {
    if (!captureDir) return;
    await page.evaluate(async selector => {
      if (selector) document.querySelector(selector).scrollIntoView({ block: 'start', behavior: 'instant' });
      await document.fonts.ready;
      await Promise.allSettled(document.getAnimations().map(animation => animation.finished));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, anchor ?? null);
    await page.capture(join(captureDir, name));
  }

  async function waitHistory(number) {
    await page.waitFor(n => document.querySelector('#pr-number')?.textContent === 'PR #' + n &&
      document.querySelector('#view-title')?.textContent === '재실행 이력', number);
  }

  async function openHistory(number) {
    const start = requests.length;
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + number + '&view=history' });
    await waitHistory(number);
    assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET /api/prs/' + number]);
  }

  async function evidenceIds(group) {
    return page.evaluate(s => [...document.querySelector(s).querySelectorAll('ol li a')].map(a => a.dataset.evidenceId), group);
  }

  await t.test('기존 PR의 8행, 기본 열림, 대상 SHA와 이전 SHA 정렬', async () => {
    await openHistory(42);
    const state = await page.evaluate(historyState);
    assert.equal(state.total, '검사 7개 · 수신 이벤트 8건');
    assert.deepEqual(state.rows, [2, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(state.open, [true, false, false, false, false, false, false]);
    assert.deepEqual(state.buttons, Array(7).fill(0));
    assert.deepEqual(await evidenceIds(first), ['ev-checkout-blocked', 'ev-previous-checkout']);
  });

  await t.test('수신 이벤트가 없는 PR에는 빈 이력 안내', async () => {
    await openHistory(44);
    const state = await page.evaluate(historyState);
    assert.equal(state.total, '검사 0개 · 수신 이벤트 0건');
    assert.deepEqual(state.rows, []);
    assert.ok(await page.evaluate(() => document.querySelector('#view').innerText.includes('수신한 검사 이벤트가 없습니다.')));
  });

  await t.test('5·6건 경계, 이전 SHA 두 개와 같은 시도의 순번, 키보드 왕복', async () => {
    await page.viewport(320, 740);
    await openHistory(46);
    const start = requests.length;
    const state = await page.evaluate(historyState);
    assert.equal(state.total, '검사 2개 · 수신 이벤트 11건');
    assert.deepEqual(state.summaries, ['이벤트 5건', '이벤트 6건']);
    assert.deepEqual(state.rows, [5, 5]);
    assert.deepEqual(state.buttons, [0, 1]);
    assert.equal(state.scrollWidth, state.width);
    const prefix = 'ev-edge-case-02-';
    const preview = ['06', '05', '03', '04', '02'].map(suffix => prefix + suffix);
    assert.deepEqual(await evidenceIds(second), preview);
    await page.click(first + ' summary');
    const toggle = second + ' button';
    await page.tabTo(toggle);
    const id = await focusedToggle(page, toggle, 'case-02 검사 기록 나머지 1건 펼치기', false);
    await pressSpace(page);
    assert.equal(await focusedToggle(page, toggle, 'case-02 검사 기록 처음 5건으로 줄이기', true), id);
    assert.deepEqual(await evidenceIds(second), [...preview, prefix + '01']);
    assert.deepEqual((await page.evaluate(historyState)).open, [false, true]);
    await pressSpace(page);
    assert.equal(await focusedToggle(page, toggle, 'case-02 검사 기록 나머지 1건 펼치기', false), id);
    assert.deepEqual(await evidenceIds(second), preview);
    assert.deepEqual((await page.evaluate(historyState)).open, [false, true]);
    assert.deepEqual(requests.slice(start), []);
  });

  await t.test('390·320px 긴 이력에서 한 검사만 펼치고 이전 SHA 원본을 열어 다시 줄임', async () => {
    await page.viewport(390, 844);
    await openHistory(45);
    const start = requests.length;
    const previewRows = Array(12).fill(5);
    const state = await page.evaluate(historyState);
    assert.equal(state.total, '검사 12개 · 수신 이벤트 288건');
    assert.equal(state.review, '검토 보류');
    assert.deepEqual(state.rows, previewRows);
    assert.deepEqual(state.buttons, Array(12).fill(1));
    assert.deepEqual(await evidenceIds(first), [24, 23, 22, 21, 20].map(n => 'ev-case-01-' + n));
    assert.deepEqual(state.summaries, Array(12).fill('이벤트 24건'));
    assert.deepEqual(state.open, Array(12).fill(true));
    assert.equal(state.viewport, 390);
    assert.equal(state.width, state.scrollWidth);
    t.diagnostic(`390px 최초 60행, 문서 높이 ${state.height}px, 본문 폭 ${state.width}px`);
    const toggle = first + ' button';
    await page.tabTo(toggle);
    const id = await focusedToggle(page, toggle, 'case-01 검사 기록 나머지 19건 펼치기', false);
    await capture('preview-390.png', '#board');
    await pressSpace(page);
    assert.equal(await focusedToggle(page, toggle, 'case-01 검사 기록 처음 5건으로 줄이기', true), id);
    await page.viewport(320, 740);
    const expanded = await page.evaluate(historyState);
    assert.deepEqual(expanded.rows, [24, ...Array(11).fill(5)]);
    assert.deepEqual(expanded.open, state.open);
    assert.deepEqual(expanded.summaries, state.summaries);
    assert.equal(expanded.total, state.total);
    assert.equal(expanded.viewport, 320);
    assert.equal(expanded.width, expanded.scrollWidth);
    t.diagnostic(`320px 한 검사 확장 79행, 본문 폭 ${expanded.width}px`);
    await capture('expanded-320.png', '#view-title');
    assert.deepEqual(requests.slice(start), []);

    await page.viewport(390, 844);
    const oldest = first + ' a[data-evidence-id="ev-case-01-01"]';
    const record = await page.evaluate(s => document.querySelector(s).closest('li').innerText, oldest);
    assert.match(record, /1차 · 순번 1/);
    assert.match(record, /이전 SHA/);
    await page.click(oldest);
    const detail = await page.waitFor(() => document.querySelector('dialog[open] .evidence-message') &&
      document.querySelector('dialog').innerText);
    for (const value of ['ev-case-01-01', '#45', '3'.repeat(40), '1차 · 순번 1', '실패', '실행함']) {
      assert.ok(detail.includes(value), value);
    }
    await capture('evidence-390.png');
    await page.key('Escape');
    await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), oldest);
    await page.click(toggle);
    assert.deepEqual((await page.evaluate(historyState)).rows, previewRows);
    assert.equal(await focusedToggle(page, toggle, 'case-01 검사 기록 나머지 19건 펼치기', false), id);
    assert.deepEqual(requests.slice(start), ['GET /api/evidence/ev-case-01-01']);
  });

  await t.test('PR을 바꾸면 이름이 같은 검사도 선택한 PR의 첫 5건으로 열림', async () => {
    await page.viewport(1100, 844);
    await openHistory(45);
    await page.click(second + ' button');
    assert.equal((await page.evaluate(historyState)).rows[1], 24);
    const start = requests.length;
    await page.click('#pr-links a[href="/?pr=46&view=history"]');
    await waitHistory(46);
    assert.deepEqual(requests.slice(start), ['GET /api/prs', 'GET /api/prs/46']);
    assert.deepEqual((await page.evaluate(historyState)).rows, [5, 5]);
    assert.equal(await page.evaluate(s => document.querySelector(s).getAttribute('aria-expanded'), second + ' button'), 'false');
    assert.ok((await evidenceIds(second)).every(id => id.startsWith('ev-edge-case-02-')));
  });

  await testHistoryRanks(t, { page, origin: stack.origin.frontend, resources, statuses, requests, posts, initial });
});
