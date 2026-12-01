import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadJson, LocalProduct, within } from '../../tests/e2e/local-product.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';

const examples = new URL('../../contracts/examples/', import.meta.url);
const [board, first, second] = await Promise.all(['board.json', 'evidence/ev-unit.json', 'evidence/ev-checkout-blocked.json']
  .map(name => loadJson(new URL(name, examples))));
const sourcePath = item => '/api/evidence/' + item.id;
const link = item => '#view a[data-evidence-id="' + item.id + '"]';

async function switchInOneTask(page) {
  const reopened = await page.evaluate(selector => {
    const dialog = document.querySelector('dialog');
    const closed = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.open), { once: true }));
    dialog.querySelector('button').click();
    document.querySelector(selector).click();
    return closed;
  }, link(second));
  assert.equal(reopened, true, '앞 창의 close가 새 창이 열린 뒤 전달됨');
}

async function expectEvidence(page, item) {
  const shown = await page.waitFor(() => {
    const body = document.querySelector('dialog[open] #evidence-body');
    const message = body?.querySelector('.evidence-message');
    if (!message) return false;
    return [body.querySelector('p').textContent, message.textContent, body.querySelector('a').getAttribute('href')];
  });
  assert.deepEqual(shown, [item.id, item.message, sourcePath(item)]);
}

// 실제 HTTP 본문의 JSON 해석이 끝난 뒤 결과나 예외를 소비 코드에 돌려주는 시점만 제어한다.
async function holdParsedSource(page) {
  await page.evaluate(path => {
    const read = Response.prototype.json;
    const parsed = Promise.withResolvers();
    const resume = Promise.withResolvers();
    window.firstRead = { parsed: parsed.promise, release: resume.resolve };
    Response.prototype.json = async function () {
      if (this.url !== location.origin + path) return read.call(this);
      Response.prototype.json = read;
      try { return await read.call(this); }
      finally { parsed.resolve(); await resume.promise; }
    };
  }, sourcePath(first));
}

async function releaseParsedSource(page) {
  await page.evaluate(() => {
    window.firstRead.release();
    return new Promise(done => requestAnimationFrame(() => done()));
  });
}

test('Windows Chrome 원본 대화상자 요청 전환', async t => {
  const requests = [];
  const responses = new Map();
  let held;
  const upstream = createServer(async (req, res) => {
    requests.push(req.method + ' ' + req.url);
    const body = responses.get(req.url);
    const pending = req.url === held?.path ? held : null;
    if (pending) {
      res.once('close', () => pending.closed.resolve(res.writableFinished));
      pending.started.resolve();
      await pending.release.promise;
    }
    if (!res.destroyed) {
      res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
      res.end(body ?? JSON.stringify({ schemaVersion: 1, error: '합성 원본 없음' }));
    }
    pending?.finished.resolve();
  });
  const parent = await realpath(tmpdir());
  const scratch = await mkdtemp(join(parent, 'qa-source-switch-'));
  const stack = new LocalProduct({ scratch, source: fileURLToPath(new URL('../../', import.meta.url)) }, 'frontend');
  const browser = new WindowsBrowser(stack);
  t.after(async () => {
    held?.release.resolve();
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
  const prPath = '/api/prs/' + board.pr.number;
  responses.set('/api/prs', JSON.stringify({ schemaVersion: 1, prs: [board.pr] }));
  responses.set(prPath, JSON.stringify(board));

  async function openBoard() {
    held?.release.resolve();
    held = undefined;
    for (const item of [first, second]) responses.set(sourcePath(item), JSON.stringify(item));
    await page.send('Page.navigate', { url: 'about:blank' });
    await page.waitFor(() => location.href === 'about:blank');
    requests.length = 0;
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=' + board.pr.number });
    await page.waitFor(selector => !!document.querySelector(selector), link(first));
    assert.deepEqual(requests.splice(0), ['GET /api/prs', 'GET ' + prPath]);
  }

  function holdHttp(item) {
    held = { path: sourcePath(item), started: Promise.withResolvers(), closed: Promise.withResolvers(),
      release: Promise.withResolvers(), finished: Promise.withResolvers() };
    return held;
  }

  await t.test('Escape로 첫 링크에 복귀하고 다음 원본과 직접 JSON 열기', async () => {
    await openBoard();
    await page.tabTo(link(first));
    await page.key('Enter');
    await expectEvidence(page, first);
    assert.ok(await page.evaluate(() => document.activeElement.matches('dialog button')));
    await page.key('Escape');
    await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), link(first));
    await page.click(link(second));
    await expectEvidence(page, second);
    await page.click('#evidence-body a');
    const rawId = await page.waitFor(path => {
      const raw = document.querySelector('pre')?.textContent;
      return location.pathname === path && raw && JSON.parse(raw).id;
    }, sourcePath(second));
    assert.equal(rawId, second.id);
    assert.deepEqual(requests, [first, second, second].map(item => 'GET ' + sourcePath(item)));
  });

  await t.test('Ctrl과 클릭으로 같은 출처의 원본을 새 탭에서 열기', async () => {
    await openBoard();
    const target = Promise.withResolvers();
    const url = stack.origin.frontend + sourcePath(first);
    const onTarget = ({ targetInfo }) => {
      if (targetInfo.type === 'page' && targetInfo.url === url) target.resolve(targetInfo.targetId);
    };
    await page.send('Target.setDiscoverTargets', { discover: true });
    page.events.on('Target.targetCreated', onTarget);
    page.events.on('Target.targetInfoChanged', onTarget);
    try {
      const point = await page.evaluate(s => {
        const anchor = document.querySelector(s);
        anchor.scrollIntoView({ block: 'center' });
        const rect = anchor.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }, link(first));
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, button: 'left', modifiers: 2, clickCount: 1, ...point });
      }
      const targetId = await within(target.promise, 5000, '직접 원본 탭 열기 대기');
      await page.send('Target.closeTarget', { targetId });
      assert.equal(await page.evaluate(() => document.querySelector('dialog').open), false);
      assert.deepEqual(requests, ['GET ' + sourcePath(first)]);
    } finally {
      page.events.off('Target.targetCreated', onTarget);
      page.events.off('Target.targetInfoChanged', onTarget);
      await page.send('Target.setDiscoverTargets', { discover: false });
    }
  });

  await t.test('같은 회차에서 닫기 버튼과 다음 원본을 누른 뒤 두 번째 200 표시', async () => {
    await openBoard();
    await page.click(link(first));
    await expectEvidence(page, first);
    const next = holdHttp(second);
    await switchInOneTask(page);
    next.release.resolve();
    await expectEvidence(page, second);
    assert.equal(await within(next.closed.promise, 5000, '두 번째 HTTP 완료 대기'), true);
    assert.deepEqual(requests, [first, second].map(item => 'GET ' + sourcePath(item)));
  });

  await t.test('첫 응답을 기다리다 닫으면 루프백 요청이 취소되고 창이 닫힌 채로 남음', async () => {
    await openBoard();
    const pending = holdHttp(first);
    await page.click(link(first));
    await within(pending.started.promise, 5000, '첫 조회 시작 대기');
    await page.key('Escape');
    assert.equal(await within(pending.closed.promise, 5000, '첫 조회 취소 대기'), false);
    const closedBody = await page.evaluate(() => document.querySelector('#evidence-body').textContent);
    pending.release.resolve();
    await within(pending.finished.promise, 5000, '늦은 원본 준비 완료 대기');
    assert.deepEqual(await page.evaluate(() => [document.querySelector('dialog').open,
      document.querySelector('#evidence-body').textContent]), [false, closedBody]);
    assert.deepEqual(requests, ['GET ' + sourcePath(first)]);
  });

  await t.test('첫 HTTP 응답 대기 중 전환하면 이전 연결만 취소', async () => {
    await openBoard();
    const previous = holdHttp(first);
    await page.click(link(first));
    await within(previous.started.promise, 5000, '이전 원본 조회 시작 대기');
    await switchInOneTask(page);
    assert.equal(await within(previous.closed.promise, 5000, '이전 원본 취소 대기'), false);
    await expectEvidence(page, second);
    previous.release.resolve();
    await within(previous.finished.promise, 5000, '이전 원본 준비 완료 대기');
    await expectEvidence(page, second);
    assert.deepEqual(requests, [first, second].map(item => 'GET ' + sourcePath(item)));
  });

  await t.test('창을 닫은 뒤 close 이벤트 직전에 완료된 원본도 표시하지 않음', async () => {
    await openBoard();
    await holdParsedSource(page);
    await page.click(link(first));
    await page.evaluate(() => window.firstRead.parsed);
    const view = await page.evaluate(async () => {
      const dialog = document.querySelector('dialog');
      const body = dialog.querySelector('#evidence-body');
      const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      dialog.querySelector('button').click();
      const before = body.textContent;
      window.firstRead.release();
      await closed;
      return { open: dialog.open, before, after: body.textContent };
    });
    assert.equal(view.open, false);
    assert.equal(view.after, view.before);
    assert.deepEqual(requests, ['GET ' + sourcePath(first)]);
  });

  await t.test('새 조회 대기 중 끝난 앞 요청은 새 원본의 ID 불일치 오류를 막지 않음', async () => {
    await openBoard();
    responses.set(sourcePath(second), JSON.stringify(first));
    await holdParsedSource(page);
    await page.click(link(first));
    await page.evaluate(() => window.firstRead.parsed);
    const next = holdHttp(second);
    await switchInOneTask(page);
    await releaseParsedSource(page);
    assert.equal(await page.evaluate(() => document.querySelector('dialog[open] #evidence-body').textContent),
      '원본을 불러오는 중입니다.');
    next.release.resolve();
    await page.waitFor(id => document.querySelector('dialog[open] #evidence-body')?.textContent ===
      id + ' · 요청한 증빙 ID와 원본이 다릅니다.', second.id);
    assert.equal(await page.evaluate(() => !!document.querySelector('#evidence-body a')), false);
    assert.deepEqual(requests, [first, second].map(item => 'GET ' + sourcePath(item)));
  });

  for (const lateFailure of [false, true]) {
    await t.test(lateFailure ? '앞 창의 늦은 JSON 오류 뒤에도 새 200 유지' : '앞 창의 늦은 성공 뒤에도 새 404 유지', async () => {
      await openBoard();
      if (lateFailure) responses.set(sourcePath(first), '{');
      else responses.delete(sourcePath(second));
      await holdParsedSource(page);
      await page.click(link(first));
      await page.evaluate(() => window.firstRead.parsed);
      const next = holdHttp(second);
      await switchInOneTask(page);
      next.release.resolve();
      if (lateFailure) await expectEvidence(page, second);
      else await page.waitFor(id => document.querySelector('dialog[open] #evidence-body')?.textContent ===
        id + ' · 요청한 자료를 찾을 수 없습니다. (HTTP 404)', second.id);
      const shown = await page.evaluate(() => document.querySelector('#evidence-body').textContent);
      await releaseParsedSource(page);
      assert.deepEqual(await page.evaluate(() => [document.querySelector('dialog').open,
        document.querySelector('#evidence-body').textContent, document.querySelector('#evidence-body a')?.getAttribute('href') ?? null]),
      [true, shown, lateFailure ? sourcePath(second) : null]);
      assert.deepEqual(requests, [first, second].map(item => 'GET ' + sourcePath(item)));
    });
  }
});
