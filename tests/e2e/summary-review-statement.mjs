import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readCompletedDownload } from './saved-handoff.mjs';

export async function inspectReviewStatement({ stack, browser, board, output, ids, wrongLine, phase, previousServer }) {
  const response = await fetch(stack.origin.frontend + '/api/prs/42/handoff', { signal: AbortSignal.timeout(7000) });
  assert.equal(response.status, 200);
  const body = Buffer.from(await response.arrayBuffer());
  await writeFile(join(output, 'plain-report.json'), body);
  const report = JSON.parse(body.toString('utf8'));
  const sections = report.summary ? [report.summary.summary, ...report.summary.unresolved, ...report.summary.nextSteps] : [];
  const wrongLineCount = sections.flatMap(text => text.split(/\r?\n/)).filter(line => line.trim() === wrongLine).length;
  const plain = { prNumber: report.prNumber, mode: report.summaryMode, reviewState: report.reviewState, reviewedAt: response.headers.get('QA-Reviewed-At'),
    sha: report.headSha, sources: report.evidence.map(item => item.id).sort(),
    wrongLinePresent: wrongLineCount > 0, wrongLineCount };
  const oldResponse = phase === 'before' || previousServer;
  assert.equal(report.summary === null, !oldResponse);
  assert.deepEqual(plain, { prNumber: board.pr.number, mode: oldResponse ? 'demo' : 'unavailable', reviewState: 'on_hold',
    reviewedAt: board.reviewedAt, sha: board.pr.headSha, sources: ids, wrongLinePresent: oldResponse, wrongLineCount: oldResponse ? 1 : 0 });

  const page = browser.page;
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42&view=handoff' });
  const visible = await page.waitFor(line => {
    const [basis, summary] = document.querySelectorAll('#view section');
    if (!basis?.querySelectorAll('tbody tr').length || !summary?.querySelector('h3')) return false;
    return { pr: document.querySelector('#pr-number').innerText,
      review: document.querySelector('#review-state').innerText, sha: document.querySelector('#head-sha').textContent,
      reviewedAt: document.querySelector('#reviewed-at').dateTime, mode: summary.querySelector('h3').innerText,
      wrongLinePresent: document.querySelector('#view').innerText.includes(line), sources: [...basis.querySelectorAll('a[data-evidence-id]')]
        .map(a => a.dataset.evidenceId).sort() };
  }, wrongLine);
  const shownBefore = phase === 'before';
  assert.deepEqual(visible, { pr: 'PR #' + board.pr.number, review: '검토 보류', sha: board.pr.headSha, reviewedAt: board.reviewedAt,
    mode: shownBefore ? '데모 요약' : '요약 미제공', wrongLinePresent: shownBefore, sources: ids });

  const folder = join(stack.dir, 'review-statement-download');
  await mkdir(folder);
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  await page.click('#save-report');
  const { path, bytes } = await readCompletedDownload(folder);
  await writeFile(join(output, basename(path)), bytes);
  const contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const lines = contents.split(/\r?\n/);
  const basisTime = board.reviewedAt.replace('T', ' ').replace(/Z$/, ' UTC');
  for (const field of ['대상 PR #' + board.pr.number, '결과 기준 SHA ' + board.pr.headSha,
    '판정 기준 시각 ' + basisTime, '검토 상태 ' + visible.review, visible.mode]) {
    assert.ok(lines.includes(field), '저장 파일에서 찾지 못한 항목 ' + field);
  }
  const wrongLineInFile = contents.includes(wrongLine);
  assert.equal(wrongLineInFile, shownBefore);
  const savedIds = [...new Set(Array.from(contents.matchAll(/\/api\/evidence\/([\w-]+)/g), match => match[1]))].sort();
  assert.deepEqual(savedIds, ids);
  return { phase, wrongLine, plain, window: visible, file: { name: basename(path), bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), wrongLinePresent: wrongLineInFile, currentSources: savedIds.length } };
}
