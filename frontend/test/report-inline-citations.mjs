import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';

export async function assertSentenceLinks(page, summary, evidence) {
  const rows = await page.evaluate(() => {
    const [, card] = document.querySelectorAll('#view section');
    return [...card.querySelectorAll('h3 + p, h4 + ul.small > li')].map(node => ({
      text: node.textContent,
      lines: node.innerText.split(/\r?\n/),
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
    text, lines: text.split(/\r?\n/),
    links: [...text.matchAll(/\[([^\[\]]+)\]/g)].map(([label, id]) => [label, id, paths.get(id)]),
  })));
}

export async function inspectDemoSummaryWidths(page, report, capture) {
  if (capture) await mkdir(capture, { recursive: true });
  const layouts = [];
  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    await page.viewport(width, height);
    await assertSentenceLinks(page, report.summary, report.evidence);
    const layout = await page.evaluate(async () => {
      await document.fonts.ready;
      const body = document.querySelector('#view h3 + p');
      if (innerWidth === 390) body.closest('section').scrollIntoView({ block: 'start', behavior: 'instant' });
      else window.scrollTo({ top: 0, behavior: 'instant' });
      return { width: innerWidth, lines: body.innerText.split(/\r?\n/).length,
        visualRows: Math.round(body.getBoundingClientRect().height / parseFloat(getComputedStyle(body).lineHeight)),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    assert.deepEqual([layout.width, layout.lines, layout.overflow], [width, 5, 0]);
    if (width === 390) assert.ok(layout.visualRows > layout.lines);
    if (capture) await page.capture(join(capture, 'summary-' + width + '.png'));
    layouts.push(layout);
  }
  return layouts;
}

export async function openFocusedCitation(page, selector, report, source) {
  assert.deepEqual(await page.evaluate(s => [document.activeElement.matches(s + ':focus-visible'),
    document.activeElement.textContent, document.activeElement.getAttribute('aria-label')], selector),
  [true, '[' + source.id + ']', '원본 근거 ' + source.id]);
  await page.key('Enter');
  const opened = await sourceDialog(page);
  assert.deepEqual([opened.id, opened.facts.PR, opened.facts.SHA, opened.facts['검사'], opened.message, opened.href],
    [source.id, '#' + report.prNumber, report.headSha, source.checkId, source.message, '/api/evidence/' + source.id]);
  await page.key('Escape');
  await page.waitFor(s => !document.querySelector('dialog').open && document.activeElement.matches(s), selector);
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
