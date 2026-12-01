import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function assertSentenceLinks(page, summary, evidence) {
  const rows = await page.evaluate(() => {
    const [, card] = document.querySelectorAll('#view section');
    return [...card.querySelectorAll('h3 + p, h4 + ul.small > li')].map(node => ({
      text: node.textContent,
      links: [...node.querySelectorAll('a')].map(a => [a.textContent, a.dataset.evidenceId, a.getAttribute('href')]),
    }));
  });
  if (!summary) {
    assert.deepEqual(rows.map(row => row.links), [[]]);
    return;
  }
  const paths = new Map(evidence.map(source => [source.id, source.sourceUrl]));
  const sentences = [summary.summary, ...summary.unresolved, ...summary.nextSteps];
  assert.deepEqual(rows, sentences.map(text => ({
    text, links: [...text.matchAll(/\[([^\[\]]+)\]/g)].map(([label, id]) => [label, id, paths.get(id)]),
  })));
}

export async function focusUnresolvedCitation(page, id, capture) {
  const list = '#view h4:first-of-type + ul.ps-3';
  const selector = list + ' a[data-evidence-id="' + id + '"]';
  const rowIds = await page.evaluate(s => [...document.querySelector(s).children].map(row =>
    [...row.querySelectorAll('a')].map(a => a.dataset.evidenceId)), list);
  const expectedIds = ['ev-checkout-blocked', 'ev-report', 'ev-keyboard', 'ev-browser', 'ev-visual', 'ev-coverage'];
  assert.deepEqual(rowIds, expectedIds.map(id => [id]));
  await page.tabTo(selector);
  const focus = await page.evaluate(s => [document.activeElement.matches(s + ':focus-visible'),
    document.activeElement.getAttribute('aria-label'), innerWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth], selector);
  assert.deepEqual(focus, [true, '원본 근거 ' + id, 320, 0]);
  if (capture) {
    await mkdir(capture, { recursive: true });
    await page.evaluate(async s => {
      await document.fonts.ready;
      document.querySelector(s).closest('section').scrollIntoView({ block: 'start', behavior: 'instant' });
    }, selector);
    await page.capture(join(capture, 'unresolved-citation-320.png'));
  }
  return selector;
}
