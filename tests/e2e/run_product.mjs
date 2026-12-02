import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as journey from './board-journey.mjs';
import * as api from './live-api.mjs';
import { firstBrowserResponses, firstViewContracts } from './browser-response-contracts.mjs';
import { readRerunContract } from './rerun-response-contract.mjs';
import { LocalProduct, command, exportProduct, loadJson, roundMs } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';
import { LiveRecording } from './live-recording.mjs';
import { policyCases } from './policy-journey.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const options = parseArgs({ options: {
  output: { type: 'string' }, record: { type: 'boolean', default: false },
  suite: { type: 'string', default: 'all' }, target: { type: 'string' },
  'rerun-response': { type: 'string' },
} }).values;

async function main() {
  assert.equal(process.platform, 'win32', 'Windows 네이티브 환경이 필요합니다.');
  assert.ok(['all', 'product', 'policy', 'smoke'].includes(options.suite), '--suite all|product|policy|smoke');
  if (options.target) assert.match(options.target, /^[a-f0-9]{7,40}$/, '--target 로컬 커밋 SHA');
  const selected = name => options.suite === 'all' || options.suite === name;
  if (options['rerun-response'] !== undefined) {
    assert.ok(selected('product') && ['before', 'after'].includes(options['rerun-response']), '기본 제품 여정의 재실행 응답 모드');
  }
  const startedAt = new Date().toISOString();
  const defaultParent = join(repo, 'ops/evidence/product');
  if (!options.output) await mkdir(defaultParent, { recursive: true });
  const output = resolve(options.output ?? join(defaultParent, startedAt.replace(/[:.]/g, '-')));
  await mkdir(output); // 과거 검증 결과를 덮어쓰지 않는다.
  const parent = await realpath(join(process.env.SystemRoot, 'Temp'));
  const scratch = await mkdtemp(join(parent, 'qa-relay-e2e-'));
  const ctx = { output, scratch, http: [], holds: [] };
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    if (ctx.clip) ctx.clip.active = false;
    console.error('현재 검사가 끝나면 이 실행이 시작한 프로세스를 정리합니다.');
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const results = [];
  const record = { startedAt, environment: { platform: 'Win32NT', windows: release(), node: process.version },
    suite: options.suite, recordingRequested: options.record, cases: results };

  async function checkpoint() {
    const counts = { passed: 0, failed: 0, skipped: 0, not_run: 0 };
    for (const step of results) counts[step.status]++;
    Object.assign(record, { counts, nonpassingReviewCases: ctx.holds, firstRerunTiming: ctx.timing,
      firstChecks: ctx.firstChecks, firstBrowserReport: ctx.firstBrowserReport });
    await writeFile(join(output, 'result.json'), JSON.stringify(record, null, 2) + '\n');
    await writeFile(join(output, 'http.jsonl'), ctx.http.map(row => JSON.stringify(row) + '\n').join(''));
  }

  async function step(id, prerequisites, action, enabled = true) {
    const missing = prerequisites.filter(name => !results.some(item => item.id === name && item.status === 'passed'));
    const item = { id };
    results.push(item);
    if (interrupted) Object.assign(item, { status: 'not_run', reason: '중단 요청' });
    else if (!enabled) Object.assign(item, { status: 'skipped', reason: '--record 생략' });
    else if (missing.length) Object.assign(item, { status: 'not_run', prerequisites: missing });
    else {
      const begin = performance.now();
      try { Object.assign(item, { observed: await action(ctx), status: 'passed' }); }
      catch (error) {
        Object.assign(item, { status: 'failed', error: String(error.message).replaceAll(scratch, '<임시 실행 폴더>') });
        console.error(id + '\n' + (error.stack ?? error));
        if (id.startsWith('ui-')) {
          const page = id === 'ui-required-skipped' ? ctx.policyBrowser?.page : ctx.browser?.page;
          if (page) {
            try {
              item.screen = await page.evaluate(() => ({ path: location.pathname + location.search,
                title: document.title, state: document.querySelector('#review-state')?.innerText,
                view: document.querySelector('#view')?.innerText.slice(0, 280), viewport: [innerWidth, innerHeight] }));
              await page.capture(join(output, 'windows-failure-' + id + '.png'));
            } catch (captureError) { item.captureError = captureError.message; }
          }
        }
      }
      item.ms = roundMs(performance.now() - begin);
    }
    console.log(item.status + ' ' + id + (item.ms === undefined ? '' : ' ' + item.ms + ' ms'));
    await checkpoint();
  }

  async function closePrimary() {
    if (ctx.clip) { ctx.clip.active = false; await ctx.clip.pump; }
    try { await ctx.browser?.close(); }
    finally { await ctx.stack.close(); }
    return { releasedPorts: ctx.stack.ports };
  }

  try {
    Object.assign(ctx, await exportProduct(repo, scratch, options.target));
    ctx.python = command('py', ['-3', '-c', 'import sys; print(sys.executable)'], repo);
    ctx.demo = await loadJson(join(ctx.source, 'contracts/examples/demo.json'));
    record.targetCommit = ctx.sha;
    record.prHeadSha = ctx.demo.pr.headSha;
    Object.assign(record.environment, {
      python: command(ctx.python, ['--version'], repo),
      powershell: command('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], repo),
    });
    ctx.stack = new LocalProduct(ctx, 'product');
    ctx.policyStack = new LocalProduct(ctx, 'policy');
    ctx.browser = new WindowsBrowser(ctx.stack);
    if (selected('product')) {
      ctx.rerunContract = await readRerunContract(ctx.source, ctx.source, options['rerun-response']);
      ctx.viewContracts = firstViewContracts(await loadJson(join(ctx.source, 'contracts/v1.schema.json')), ctx.demo.pr.number);
      await step('product-services', [], () => ctx.stack.startServices());
      await step('initial-board-http', ['product-services'], api.verifyInitialBoard);
      await step('initial-report-and-originals', ['initial-board-http'], api.verifyInitialReport);
      await step('windows-browser', ['product-services'], () => ctx.browser.open());
      await step('ui-initial', ['initial-board-http', 'windows-browser'], journey.initialScreen);
      await step('record-start', ['ui-initial'], async () => {
        ctx.clip = new LiveRecording();
        await ctx.clip.start(ctx.browser);
      }, options.record);
      await step('ui-keyboard-source', ['ui-initial'], journey.keyboardSource);
      await step('ui-narrow-320', ['ui-initial'], journey.narrowScreen);
      await step('ui-initial-history', ['ui-initial'], journey.initialHistory);
      await step('ui-initial-report', ['ui-initial', 'initial-report-and-originals'], journey.initialReport);
      await step('ui-first-rerun', ['ui-initial-report'], journey.firstRerun);
      await step('ui-rerun-twice', ['ui-first-rerun'], journey.repeatedRerun);
      await step('ai-stop-originals', ['ui-first-rerun'], api.stopSummary);
      await step('ui-summary-unavailable', ['ai-stop-originals'], journey.unavailableScreen);
      await step('ai-restart', ['ai-stop-originals'], api.restoreSummary);
      await step('ui-summary-restored', ['ai-restart'], journey.recoveredScreen);
      await step('record-playback', ['record-start', 'ui-summary-restored'],
        () => ctx.clip.finish(join(output, 'windows-pr42.webm')), options.record);
      await step('product-shutdown', [], closePrimary);
    }

    if (selected('policy')) {
      for (const [id, deps, action] of policyCases(ctx)) await step(id, deps, action);
      await step('policy-shutdown', [], async () => {
        try { await ctx.policyBrowser?.close(); }
        finally { await ctx.policyStack.close(); }
        return { releasedPorts: ctx.policyStack.ports };
      });
    }
    if (selected('smoke')) {
      for (const withoutAi of [false, true]) {
        const id = withoutAi ? 'smoke-without-ai' : 'smoke-demo';
        await step(id, [], () => new LocalProduct(ctx, id).smoke(withoutAi));
      }
    }
    if (selected('product') || selected('policy')) await step('actual-response-schemas', [], () => {
      const json = command('pwsh', ['-NoProfile', '-File', join(repo, 'tests/e2e/Test-LiveContracts.ps1'),
        '-Trace', join(output, 'http.jsonl'), '-Schema', join(ctx.source, 'contracts/v1.schema.json')], repo);
      const result = JSON.parse(json);
      const expected = new Set(['Board', 'Evidence', 'Handoff']);
      if (selected('product')) {
        expected.add('PrList').add('SummaryOutput');
        const first = firstBrowserResponses(ctx.http, ctx.viewContracts);
        const posts = ctx.http.filter(row => row.client === 'chrome' && row.action === 'rerun');
        assert.equal(posts.length, 2);
        const browserRows = [...first, ...posts];
        assert.equal(new Set(browserRows.map(row => row.requestId)).size, 4);
        for (const row of browserRows) expected.add(row.shape);
      }
      if (selected('policy')) { expected.add('Error'); expected.add('EventReceipt'); }
      assert.deepEqual(Object.keys(result.shapes).sort(), [...expected].sort());
      assert.equal(result.checked, ctx.http.length);
      assert.deepEqual(result.failures, []);
      return result;
    });
  } finally {
    if (ctx.clip) { ctx.clip.active = false; await ctx.clip.pump; }
    // 조기 예외가 발생해도 생성한 프로세스와 mkdtemp가 돌려준 디렉터리만 정리한다.
    const cleanup = await Promise.allSettled([ctx.browser, ctx.policyBrowser, ctx.stack, ctx.policyStack]
      .filter(Boolean).map(resource => resource.close()));
    const cleanupErrors = cleanup.filter(result => result.status === 'rejected').map(result => String(result.reason));
    if (cleanupErrors.length) record.cleanupErrors = cleanupErrors;
    const actual = await realpath(scratch);
    assert.equal(dirname(actual).toLowerCase(), parent.toLowerCase());
    assert.match(basename(actual), /^qa-relay-e2e-[a-z0-9]+$/i);
    await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 250 });
    record.finishedAt = new Date().toISOString();
    record.interrupted = interrupted;
    record.artifacts = [];
    for (const file of (await readdir(output)).sort().filter(file => /\.(png|webm|jsonl)$/.test(file))) {
      const bytes = await readFile(join(output, file));
      const item = { file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      if (file.endsWith('.png')) { item.width = bytes.readUInt32BE(16); item.height = bytes.readUInt32BE(20); }
      record.artifacts.push(item);
    }
    await checkpoint();
    console.log(JSON.stringify(record.counts), output);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    if (record.counts.failed || record.counts.not_run || cleanupErrors.length) process.exitCode = 1;
    if (interrupted) process.exitCode = 130;
  }
}

await main();
