import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { verifyRecording } from './live-recording.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.argv.length, 3, 'node tests/e2e/replay_recording.mjs <기록된 WebM>');
const path = resolve(process.argv[2]);
const manifest = JSON.parse(await readFile(join(dirname(path), 'result.json'), 'utf8'));
const entry = manifest.artifacts.find(item => item.file === basename(path));
assert.ok(entry, '실행 결과의 파일 목록에 영상이 없습니다.');
const bytes = await readFile(path);
const sha256 = createHash('sha256').update(bytes).digest('hex');
assert.equal(sha256, entry.sha256);
const parent = await realpath(join(process.env.SystemRoot, 'Temp'));
const dir = await mkdtemp(join(parent, 'qa-relay-replay-'));
const browser = new WindowsBrowser({ dir });
const startedAt = new Date().toISOString();
try {
  const { browser: version, platform } = await browser.open();
  const media = await verifyRecording(browser.page, path);
  console.log(JSON.stringify({ targetCommit: manifest.targetCommit, productRunStartedAt: manifest.startedAt,
    productRunFinishedAt: manifest.finishedAt, startedAt, finishedAt: new Date().toISOString(),
    file: basename(path), sha256, browser: version, platform, ...media }, null, 2));
} finally {
  try { await browser.close(); }
  finally {
    const actual = await realpath(dir);
    assert.equal(dirname(actual).toLowerCase(), parent.toLowerCase());
    assert.match(basename(actual), /^qa-relay-replay-[a-z0-9]+$/i);
    await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 250 });
  }
}
