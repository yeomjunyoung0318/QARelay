import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from './ci-handoff-screen.mjs';
import { within } from './local-product.mjs';

const id = 'ev-unit';
const evidencePath = '/api/evidence/' + id;
const sourceLink = '#view a[data-evidence-id="' + id + '"]';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function inspectLargeSequence(stack, page, phase) {
  const template = JSON.parse(await readFile(join(stack.evidence, 'ev-unit.json'), 'utf8'));
  const observations = [];
  for (const [index, sequence] of ['9007199254740992', '9007199254740993'].entries()) {
    const id = 'ev-unit-sequence-' + index;
    // 전송하는 정수의 자릿수는 Chrome에서 반올림될 수 있어 원본 JSON 바이트에서 별도로 확인한다.
    const source = { ...template, id, attempt: index + 2, sequence: JSON.rawJSON(sequence) };
    await writeFile(join(stack.evidence, id + '.json'), JSON.stringify(source), { flag: 'wx' });
    const { id: templateId, kind, executed, message, ...fields } = template;
    const event = { ...fields, attempt: source.attempt, sequence: source.sequence, evidenceId: id, eventId: 'event-' + id };
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', body: event, status: 201 });
    assert.equal(receipt.result, 'accepted');
    const path = '/api/evidence/' + id;
    const original = await fetch(stack.origin.frontend + path);
    const raw = await original.text();
    assert.equal(original.status, 200);
    assert.equal(JSON.parse(raw, (key, value, ctx) => key === 'sequence' ? ctx.source : value).sequence, sequence);
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42' });
    const selector = '#view a[data-evidence-id="' + id + '"]';
    await page.waitFor(s => document.querySelector(s)?.getClientRects().length, selector);
    await page.click(selector);
    const dialog = await page.waitFor(() => {
      const body = document.querySelector('dialog[open] #evidence-body');
      if (!body || body.innerText.includes('불러오는 중')) return false;
      const rank = [...body.querySelectorAll('dt')].find(term => term.innerText === '시도 · 순번');
      return { rank: rank?.nextElementSibling.innerText ?? null, rawLink: body.querySelector('a')?.getAttribute('href') ?? null,
        message: body.querySelector('.evidence-message')?.innerText ?? body.innerText };
    });
    observations.push({ sequence, httpStatus: original.status, ...dialog });
    if (phase === 'candidate') {
      assert.equal(dialog.rank, null);
      assert.equal(dialog.rawLink, null);
      assert.match(dialog.message, /형식/);
    } else {
      const displayed = phase === 'before' ? String(Number(sequence)) : sequence;
      assert.equal(dialog.rank, `${source.attempt}차 · 순번 ${displayed}`);
      assert.equal(dialog.rawLink, path);
      assert.equal(dialog.message, message);
    }
  }
  return observations;
}

async function holdOriginal(file) {
  // 별도 프로세스가 전용 임시 원본을 읽는 동안에만 Windows 공유 읽기를 제한한다.
  const script = `
$ErrorActionPreference = 'Stop'
$stream = [IO.File]::Open($env:QA_TEST_ORIGINAL, 'Open', 'Read', 'None')
try {
    [Console]::WriteLine('ready')
    [Console]::Out.Flush()
    [void][Console]::ReadLine()
} finally { $stream.Dispose() }
`;
  const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, QA_TEST_ORIGINAL: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  const closed = once(child, 'close');
  try {
    const [output] = await within(Promise.race([once(child.stdout, 'data'), closed]), 5000, '원본 잠금 준비 시간 초과');
    assert.equal(String(output).trim(), 'ready');
  } catch (error) {
    child.kill();
    await closed;
    throw error;
  }
  return async () => {
    child.stdin.end('\n');
    try { assert.deepEqual(await within(closed, 4000, '원본 잠금 해제 시간 초과'), [0, null]); }
    finally { if (child.exitCode === null) { child.kill(); await closed; } }
  };
}

export async function inspectBusySource(stack, page, mode) {
  const boardPath = '/api/prs/42';
  const first = await stack.request(boardPath, 'Board');
  const ready = await stack.request('/api/demo/prs/42/rerun', 'Board', {
    method: 'POST', body: { expectedHeadSha: first.pr.headSha },
  });
  assert.equal(ready.reviewState, 'reviewable');
  const file = join(stack.evidence, id + '.json');
  const original = await readFile(file);
  const expected = JSON.parse(original);
  const path = stack.origin.frontend + evidencePath;
  const browserResponses = [];
  const observed = ({ response }) => { if (response.url === path) browserResponses.push(response.status); };
  await page.send('Network.enable');
  page.events.on('Network.responseReceived', observed);
  let release = await holdOriginal(file);
  try {
    const info = await stat(file);
    assert.equal(info.size, original.length);
    const detail = await stack.request(boardPath + '/handoff?include=checks', 'HandoffWithChecks');
    const row = detail.checks.find(check => check.checkId === expected.checkId);
    assert.deepEqual([detail.report.reviewState, row.status, row.reason, row.evidenceId, row.sourceUrl],
      ['on_hold', 'unknown', 'evidence_missing', null, null]);
    assert.ok(!detail.report.evidence.some(source => source.id === id));
    await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42&view=handoff' });
    const rowText = await page.waitFor(name => {
      const row = [...document.querySelectorAll('#view tr')].find(tr => tr.cells[0]?.innerText.includes(name));
      return row?.innerText.includes('미확인') && row.innerText;
    }, expected.checkId);
    assert.equal(rowText.includes('원본 소실'), mode === 'before');
    await page.click('#history-nav');
    await page.waitFor(s => Boolean(document.querySelector(s)), sourceLink);
    const groupClosed = await page.evaluate(s => !document.querySelector(s).closest('details').open, sourceLink);
    if (groupClosed) {
      await page.click('#view details:has(a[data-evidence-id="' + id + '"]) > summary');
    }
    await page.click(sourceLink);
    const errorText = await page.waitFor(() => {
      const body = document.querySelector('dialog[open] #evidence-body');
      return body?.innerText.includes('503') && body.innerText;
    });
    const retry = await page.evaluate(() => document.querySelector('#evidence-body button')?.textContent ?? null);
    assert.equal(Boolean(retry), mode === 'after');
    assert.deepEqual(browserResponses, [503]);
    const unlock = release;
    release = null;
    await unlock();
    if (retry) {
      await page.click('#evidence-body button');
    } else {
      await page.key('Escape');
      await page.click(sourceLink);
    }
    const source = await sourceDialog(page);
    assert.deepEqual([source.id, source.facts.SHA, source.facts['실제 실행'], source.message],
      [id, ready.pr.headSha, '실행함', expected.message]);
    assert.deepEqual(browserResponses, [503, 200]);
    const restored = await stack.request(boardPath, 'Board');
    assert.deepEqual(restored, ready);
    const digest = sha256(await readFile(file));
    assert.equal(digest, sha256(original));
    return { id, originalBytes: info.size, sha256: digest, rowText, errorText, retry,
      browserResponses, sourceRecoveryActions: retry ? 1 : 2, restoredDetails: source,
      reviewStates: [ready.reviewState, detail.report.reviewState, restored.reviewState], history: restored.history.length };
  } finally {
    page.events.off('Network.responseReceived', observed);
    if (release) await release();
  }
}
