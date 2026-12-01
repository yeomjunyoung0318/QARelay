import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readCompletedDownload } from './saved-handoff.mjs';

export async function inspectReviewStatement({ stack, browser, board, output, ids, wrongLine, phase, previousServer }) {
  const response = await fetch(stack.origin.frontend + '/api/prs/42/handoff', { signal: AbortSignal.timeout(7000) });
  assert.equal(response.status, 200);
  const report = await response.json();
  const plain = { mode: report.summaryMode, reviewState: report.reviewState, reviewedAt: response.headers.get('QA-Reviewed-At'),
    sha: report.headSha, sources: report.evidence.map(item => item.id).sort(),
    wrongLinePresent: Boolean(report.summary?.summary.split('\n').includes(wrongLine)) };
  const oldResponse = phase === 'before' || previousServer;
  assert.deepEqual(plain, { mode: oldResponse ? 'demo' : 'unavailable', reviewState: 'on_hold',
    reviewedAt: board.reviewedAt, sha: board.pr.headSha, sources: ids, wrongLinePresent: oldResponse });

  const page = browser.page;
  await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42&view=handoff' });
  const visible = await page.waitFor(line => {
    const [basis, summary] = document.querySelectorAll('#view section');
    if (!basis?.querySelectorAll('tbody tr').length || !summary?.querySelector('h3')) return false;
    return { review: document.querySelector('#review-state').innerText, sha: document.querySelector('#head-sha').textContent,
      reviewedAt: document.querySelector('#reviewed-at').dateTime, mode: summary.querySelector('h3').innerText,
      wrongLinePresent: summary.textContent.includes(line), sources: [...basis.querySelectorAll('a[data-evidence-id]')]
        .map(a => a.dataset.evidenceId).sort() };
  }, wrongLine);
  const shownBefore = phase === 'before';
  assert.deepEqual(visible, { review: '검토 보류', sha: board.pr.headSha, reviewedAt: board.reviewedAt,
    mode: shownBefore ? '데모 요약' : '요약 미제공', wrongLinePresent: shownBefore, sources: ids });

  const folder = join(stack.dir, 'review-statement-download');
  await mkdir(folder);
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  await page.click('#save-report');
  const { path, bytes } = await readCompletedDownload(folder);
  await writeFile(join(output, basename(path)), bytes);
  const contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assert.equal(contents.includes('검토 상태 검토 보류'), true);
  const wrongLineInFile = contents.split(/\r?\n/).includes(wrongLine);
  assert.equal(wrongLineInFile, shownBefore);
  assert.ok(ids.every(id => contents.includes('/api/evidence/' + id)));
  return { phase, wrongLine, plain, window: visible, file: { name: basename(path), bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), wrongLinePresent: wrongLineInFile, currentSources: ids.length } };
}
