import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { observeApi } from '../../tests/e2e/ci-handoff-screen.mjs';
import { command, exportProduct, loadJson, LocalProduct } from '../../tests/e2e/local-product.mjs';
import { readCompletedDownload } from '../../tests/e2e/saved-handoff.mjs';
import { WindowsBrowser } from '../../tests/e2e/windows-browser.mjs';
import { assertSummaryDownload } from './report-summary-files.mjs';

const source = fileURLToPath(new URL('../../', import.meta.url));
const board = await loadJson(join(source, 'contracts/examples/board.json'));
const demo = await loadJson(join(source, 'frontend/test/fixtures/pr42-demo-summary.json'));
const correct = '백엔드 판정 · 검토 보류';
const opposite = '백엔드 판정 · 검토 가능';
const handoffPath = '/api/prs/42/handoff';
const versions = [
  { target: '8652b02', plain: true }, { target: '8544516', plain: false },
];

for (const { target, plain } of versions) {
  test((plain ? '일반' : '상세') + ' 백엔드 ' + target + '의 반대 판정 차단과 같은 주소의 복구', async t => {
    assert.equal(process.platform, 'win32');
    const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
    const workRoot = join(source, 'frontend/.qa-relay');
    await mkdir(workRoot, { recursive: true });
    const root = await realpath(workRoot);
    const scratch = await mkdtemp(join(root, 'legacy-review-'));
    const stack = new LocalProduct({ source, scratch, python }, 'frontend');
    const browser = new WindowsBrowser(stack);
    let summary;
    const calls = [];
    const provider = createServer((request, response) => {
      calls.push(request.method + ' ' + request.url);
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(summary));
    });
    t.after(async () => {
      try { await browser.close(); }
      finally {
        if (provider.listening) {
          const closed = once(provider, 'close');
          provider.close();
          provider.closeAllConnections();
          await closed;
        }
        await stack.close();
        const owned = await realpath(scratch);
        assert.equal(dirname(owned).toLowerCase(), root.toLowerCase());
        assert.ok(basename(owned).startsWith('legacy-review-'));
        await rm(owned, { recursive: true, maxRetries: 4, retryDelay: 100 });
      }
    });
    stack.backendSource = (await exportProduct(source, scratch, target)).source;
    await stack.prepare();
    stack.env.QA_AI_ENABLED = '1';
    delete stack.env.QA_ADDITIONAL_DEMOS_DIR;
    provider.listen(stack.ports.ai, '127.0.0.1');
    await once(provider, 'listening');
    await stack.start('backend');
    await stack.start('frontend');
    await browser.open();
    const page = browser.page;
    const api = await observeApi(page, stack.origin.frontend);
    const requests = [];
    page.events.on('Network.requestWillBeSent', ({ request }) => {
      const url = new URL(request.url);
      if (url.origin === stack.origin.frontend && url.pathname.startsWith('/api/')) requests.push(request.method + ' ' + url.pathname + url.search);
    });

    for (const available of [false, true]) {
      summary = available ? demo : { ...demo, summary: demo.summary.replace(correct, opposite) };
      requests.length = 0;
      if (available) await page.send('Page.reload', { ignoreCache: true });
      else await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42&view=handoff' });
      await page.waitFor(mode => document.querySelectorAll('#view section')[1]?.querySelector('h3')?.textContent === mode,
        available ? '데모 요약' : '요약 미제공');
      const { value, headers } = await api(handoffPath);
      assert.equal(Object.hasOwn(value, 'checks'), !plain);
      const report = plain ? value : value.report;
      assert.equal(report.summaryMode, 'demo');
      assert.deepEqual(report.summary, summary);
      assert.equal(report.summary.summary.includes(opposite), !available);
      assert.equal(Object.entries(headers).find(([key]) => key.toLowerCase() === 'qa-reviewed-at')?.[1], board.reviewedAt);
      const downloads = await mkdtemp(join(scratch, 'download-'));
      await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
      await page.tabTo('#save-report');
      await page.key('Space');
      const { bytes } = await readCompletedDownload(downloads);
      assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const screen = await assertSummaryDownload(page, { text }, { board, report, plain, available });
      assert.deepEqual(screen.sources, board.checks.map(row => row.sourceUrl).sort());
      assert.ok(!screen.text.includes(opposite) && !text.includes(opposite));
      assert.deepEqual(requests, ['GET /api/prs', 'GET ' + handoffPath + '?include=checks']);
      t.diagnostic(target + ' · ' + screen.mode + ' · 원본 ' + screen.sources.length + '건 · 다운로드 ' + bytes.length + '바이트');
    }
    assert.deepEqual(calls, ['POST /v1/summaries', 'POST /v1/summaries']);
  });
}
