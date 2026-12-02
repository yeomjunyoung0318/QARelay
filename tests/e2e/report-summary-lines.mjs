import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readCompletedDownload } from './saved-handoff.mjs';

export async function inspectSummaryLines(page, stack, report, phase, output) {
  const sourceLines = report.summary.summary.split(/\r?\n/);
  assert.ok(sourceLines.length > 2);
  const screens = [];
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    await page.viewport(width, height);
    const screen = await page.evaluate(async () => {
      await document.fonts.ready;
      const heading = [...document.querySelectorAll('#view h3')].find(node => node.innerText === '데모 요약');
      const body = [];
      for (let node = heading.nextElementSibling; node && node.tagName !== 'H4'; node = node.nextElementSibling) {
        body.push(node);
      }
      heading.scrollIntoView({ block: 'start', behavior: 'instant' });
      const position = heading.getBoundingClientRect();
      return { width: innerWidth, visibleHeading: position.top >= 0 && position.bottom <= innerHeight,
        renderedLines: body.map(node => node.innerText).join('\n').split(/\r?\n/),
        links: body.flatMap(node => [...node.querySelectorAll('a')].map(link => link.getAttribute('href'))),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    assert.equal(screen.width, width);
    assert.ok(screen.visibleHeading);
    assert.equal(screen.overflow, 0);
    assert.deepEqual(screen.renderedLines, phase === 'before' ? [sourceLines.join(' ')] : sourceLines);
    assert.deepEqual(screen.links, ['/api/evidence/ev-unit', '/api/evidence/ev-checkout-blocked']);
    if (width === 390) await page.capture(join(output, 'summary-390.png'));
    screens.push(screen);
  }
  const folder = join(stack.dir, 'download-summary-lines');
  await mkdir(folder);
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  await page.click('#save-report');
  const { bytes } = await readCompletedDownload(folder);
  const saved = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const summary = saved.split('\r\n데모 요약\r\n')[1]?.split('\r\n\r\n미해결 항목\r\n')[0];
  assert.deepEqual(summary?.split('\r\n'), sourceLines);
  return { phase, sourceLines, screens, savedLines: summary.split('\r\n'), downloadBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}
