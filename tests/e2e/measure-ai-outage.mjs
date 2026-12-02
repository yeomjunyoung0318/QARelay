import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, exportProduct, LocalProduct, roundMs } from './local-product.mjs';

// 명시적 비활성과 달리, 이미 요약을 제공하던 프로세스가 종료된 시점부터 측정한다.
const repo = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: { target: { type: 'string' }, samples: { type: 'string', default: '7' } } });
const count = Number(values.samples);
assert.equal(process.platform, 'win32');
assert.ok(Number.isInteger(count) && count >= 2 && count <= 40, '표본 수 2~40');
if (values.target) assert.match(values.target, /^[a-f0-9]{7,40}$/);

function checkReport(report, board, mode) {
  assert.equal(report.summaryMode, mode);
  assert.equal(report.headSha, board.pr.headSha);
  assert.equal(report.prNumber, board.pr.number);
  assert.equal(report.reviewState, board.reviewState);
  assert.deepEqual(report.scope, board.checks.map(row => row.checkId));
  const sources = board.checks.filter(row => row.evidenceId).map(row => row.evidenceId).sort();
  assert.deepEqual(report.evidence.map(source => source.id).sort(), sources);
  if (mode === 'unavailable') assert.equal(report.summary, null);
  else assert.ok(report.summary.evidenceIds.every(id => sources.includes(id)));
  return { mode, review: board.reviewState, originals: sources };
}

async function main() {
  const folder = join(repo, '.qa-relay', 'measurements');
  await mkdir(folder, { recursive: true });
  const scratch = await mkdtemp(join(folder, 'ai-outage-'));
  const target = await exportProduct(repo, scratch, values.target ?? 'HEAD');
  const python = command('py', ['-3', '-c', 'import sys; print(sys.executable)']);
  const context = { scratch, source: target.source, python, http: [] };
  const product = new LocalProduct(context, 'outage');
  const result = {
    codeSha: target.sha, environment: { windows: release(), node: process.version, python: command(python, ['--version']) },
    source: 'local-synthetic', startedAt: new Date().toISOString(), samples: count, observations: [],
  };
  try {
    await product.prepare();
    product.env.QA_AI_ENABLED = '1';
    delete product.env.QA_AI_CONNECT_TIMEOUT_MS;
    delete product.env.QA_ADDITIONAL_DEMOS_DIR;
    delete product.env.QA_OTLP_DIR;
    for (const name of ['ai', 'backend', 'frontend']) await product.start(name);
    let board = await product.board();
    result.baseline = checkReport(await product.handoff(), board, 'demo');
    await product.stop('ai');
    for (let index = 0; index < count; index++) {
      if (index === Math.ceil(count / 2)) {
        board = await product.request('/api/demo/prs/42/rerun', 'Board', { method: 'POST' });
        assert.equal(board.reviewState, 'reviewable');
      }
      const start = performance.now();
      const report = await product.handoff();
      const elapsedMs = roundMs(performance.now() - start);
      const verified = checkReport(report, board, 'unavailable');
      result.observations.push({ sample: index + 1, elapsedMs, review: verified.review, originals: verified.originals.length });
    }
    await product.start('ai');
    result.firstRequestAfterRestart = checkReport(await product.handoff(), board, 'demo');
    const durations = result.observations.map(row => row.elapsedMs).sort((a, b) => a - b);
    result.latencyMs = { p50: durations[Math.ceil(count * 0.50) - 1], p95: durations[Math.ceil(count * 0.95) - 1] };
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed';
    result.error = error.message;
    throw error;
  } finally {
    try {
      await product.close();
    } catch (error) {
      result.status = 'failed';
      result.cleanupError = error.message;
      throw error;
    } finally {
      result.finishedAt = new Date().toISOString();
      const path = join(scratch, 'outage.json');
      await writeFile(path, JSON.stringify(result, null, 2) + '\n');
      console.log(JSON.stringify({ path, sha: result.codeSha, status: result.status,
        observed: result.observations.length, unmeasured: count - result.observations.length, latencyMs: result.latencyMs }));
    }
  }
}

await main();
