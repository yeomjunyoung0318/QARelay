import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertSentenceLinks } from './report-inline-citations.mjs';

const labels = { on_hold: '검토 보류', reviewable: '검토 가능' };
const utc = time => time.replace('T', ' ').replace(/Z$/, ' UTC');

export async function assertSummaryDownload(page, file, { board, report, plain, available }) {
  const screen = await page.evaluate(() => {
    const [basis, card] = document.querySelectorAll('#view section');
    const rows = [...basis.querySelectorAll('tbody tr')];
    return {
      pr: document.querySelector('#pr-number').textContent, sha: document.querySelector('#head-sha').textContent,
      review: document.querySelector('#review-state').textContent, time: document.querySelector('#reviewed-at').dateTime,
      fields: Object.fromEntries([...basis.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])),
      rows: rows.length, required: rows.filter(row => row.cells[0].lastElementChild.textContent === '필수')
        .map(row => [row.cells[0].firstElementChild.textContent, row.querySelector('.badge').textContent]),
      sources: [...basis.querySelectorAll('a[data-evidence-id]')].map(a => a.getAttribute('href')).sort(),
      mode: card.querySelector('h3').textContent, text: card.textContent,
      citations: [...card.querySelectorAll('h4:last-of-type + ul a[data-evidence-id]')].map(a => a.dataset.evidenceId),
    };
  });
  const summary = report.summary, review = labels[board.reviewState];
  const checkoutStatus = board.checks.find(row => row.checkId === 'checkout-flow').status;
  const checkout = { environment_blocked: '환경 차단', passed: '통과' }[checkoutStatus];
  assert.deepEqual([screen.pr, screen.sha, screen.review, screen.time], ['PR #42', board.pr.headSha, review, board.reviewedAt]);
  assert.equal(screen.rows, plain ? 0 : board.checks.length);
  assert.deepEqual(screen.required, plain ? [] : [['unit-tests', '통과'], ['checkout-flow', checkout]]);
  assert.ok(file.text.includes(plain ? '검사별 상세 미제공' : 'checkout-flow · 필수 · ' + checkout));
  assert.deepEqual(screen.fields, {
    '대상 PR': '#42', '결과 기준 SHA': report.headSha, '판정 기준 시각': utc(board.reviewedAt), '생성 시각': utc(report.generatedAt),
    '검토 상태': review, '검사 범위': report.scope.join(', '), '미확인 검사': report.unverified.join(', ') || '없음',
  });
  const fileLines = file.text.split('\r\n');
  for (const [name, value] of Object.entries(screen.fields)) assert.ok(fileLines.includes(name + ' ' + value));
  assert.deepEqual(screen.sources, report.evidence.map(source => source.sourceUrl).sort());
  for (const source of report.evidence) assert.ok(file.text.includes(source.id + ' (' + source.sourceUrl + ')'));
  assert.equal(screen.mode, available ? '데모 요약' : '요약 미제공');
  assert.equal(fileLines.includes('데모 요약'), available);
  assert.deepEqual(screen.citations, available ? summary.evidenceIds : []);
  await assertSentenceLinks(page, available ? summary : null, report.evidence);
  assert.ok(!screen.text.includes('ev-previous-checkout') && !file.text.includes('ev-previous-checkout'));
  if (available) {
    for (const text of [summary.summary, ...summary.unresolved, ...summary.nextSteps]) {
      assert.ok(screen.text.includes(text) && file.text.includes(text.replace(/\r?\n/g, '\r\n')), text);
    }
  } else {
    assert.ok(file.text.endsWith('\r\n요약 미제공\r\n'));
    assert.ok(!screen.text.includes('[') && !file.text.includes('['));
  }
  return screen;
}

export async function testReviewStatements(t, page, checkSummaryFile, rounds) {
  const output = process.env.QA_REVIEW_STATEMENT_CAPTURE_DIR;
  for (const plain of [false, true]) {
    for (const { board, template } of rounds) {
      const held = board.reviewState === 'on_hold';
      const correct = '백엔드 판정 · ' + labels[board.reviewState];
      const opposite = held ? '백엔드 판정 · 검토 가능' : '백엔드 판정 · 검토 보류';
      const base = { ...template.summary, summary: '현재 단위 검사 [ev-unit]',
        unresolved: ['보고서 형식 관찰 [ev-report]'], nextSteps: ['원본을 다시 확인한다.'],
        evidenceIds: template.evidence.map(source => source.id) };
      const unknown = '백엔드 판정 · 미확인';
      const suffixed = correct + ' [ev-unit]';
      const prose = { ...base, summary: '이전 설명의 예시는 ' + opposite + '였다. [ev-unit]' };
      const oppositeInSummary = { ...base, summary: correct + '\n \t' + opposite + '  \n' + base.summary };
      const extraSpace = correct.replace('검토 ', '검토  ');
      const repeated = { ...base, summary: base.summary + '\r\n \t' + correct + '  \r\n' + correct,
        unresolved: [...base.unresolved, '\t' + correct + ' '], nextSteps: [base.nextSteps[0] + '\n' + correct + '\t'] };
      const cases = [
        ['판정 줄 없는 일반 서술', prose],
        ['요약 본문의 반대 판정', oppositeInSummary, opposite],
        ['미해결 항목의 반대 판정', { ...base, unresolved: [...base.unresolved, correct + '\r\n\t' + opposite + ' '] }, opposite],
        ['다음 단계의 반대 판정', { ...base, nextSteps: [correct, base.nextSteps[0] + '\n  ' + opposite + '\t'] }, opposite],
        ['알 수 없는 표준 값', { ...base, unresolved: [unknown] }, unknown],
        ['값 안의 여분 공백', { ...base, nextSteps: [extraSpace] }, extraSpace],
        ['판정 줄에 덧붙인 현재 인용', { ...base, summary: suffixed }, suffixed],
        ['같은 주소 새로고침으로 반복된 정상 판정 복구', repeated],
      ];
      const shape = plain ? '일반' : '상세';
      for (const [name, summary, rejected] of cases) {
        await t.test(shape + ' 보고서 · ' + labels[board.reviewState] + ' · ' + name, async () => {
          const { file, screen } = await checkSummaryFile(summary, !rejected, { plain, board,
            template: { ...template, generatedAt: held ? '2026-01-12T10:07:30Z' : '2026-01-12T10:11:30Z' },
            reload: summary === repeated });
          assert.equal(screen.sources.length, 7);
          if (rejected) {
            assert.equal(await page.evaluate(line => document.querySelector('#board').textContent.includes(line), rejected), false);
            assert.ok(!file.text.includes(rejected));
          }
          if (held && summary === oppositeInSummary) {
            t.diagnostic(shape + ' 보고서 · 반대 문구 화면 0건·파일 0건 · 원본 7건 · UTF-8 ' + file.bytes.length + '바이트 · SHA-256 ' + file.hash);
            if (output) {
              const dir = join(output, plain ? 'plain' : 'detailed');
              await mkdir(dir, { recursive: true });
              await copyFile(file.path, join(dir, file.name));
              if (!plain) {
                await page.viewport(1440, 1050);
                await page.evaluate(async () => { await document.fonts.ready; });
                await page.capture(join(dir, 'summary-unavailable.png'));
              }
            }
          }
        });
      }
      if (plain && held) {
        await t.test('UTC 헤더가 없는 일반 보고서의 반대 판정과 보드 대조', async () => {
          const { file, screen } = await checkSummaryFile(oppositeInSummary, false, { plain, board, template, header: null });
          assert.equal(screen.sources.length, 7);
          assert.ok(!screen.text.includes(opposite) && !file.text.includes(opposite));
        });
      }
    }
  }
}
