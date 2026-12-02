import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function testCheckCitations(t, page, checkSummaryFile, { demo, board, report }) {
  const unit = '필수 검사 unit-tests · 통과 [ev-unit]';
  const mixedUnit = '필수 검사 unit-tests · 통과 [ev-checkout-blocked]';
  const mixedOptional = '선택 검사 report-format · 실패 [ev-unit]';
  const outside = '선택 검사 retired-check · 기록 확인 [ev-report]';
  assert.ok(demo.summary.includes(unit));
  const recorded = { ...demo, summary: demo.summary.replace(unit, mixedUnit) };
  const prose = { ...demo, summary: '함께 볼 원본 [ev-checkout-blocked]과 [ev-unit]', unresolved: [], nextSteps: [] };
  const recovered = { ...demo, summary: demo.summary + '\r\n  ' + unit + ' [ev-unit]  ',
    nextSteps: [...demo.nextSteps, '참고 예시 ' + mixedUnit + ' · 관련 원본 [ev-report]', unit,
      '선택 검사 report-format · 인용 없는 인계 메모'] };
  const template = { ...report, evidence: [...report.evidence].reverse() };
  const capture = process.env.QA_CHECK_CITATIONS_CAPTURE_DIR;

  for (const [shape, options, hasRows] of [
    ['상세', { plain: false }, true],
    ['일반 · UTC 헤더 있음', { plain: true }, false],
    ['일반 · 보드 대조', { plain: true, header: null }, true],
  ]) {
    const cases = [
      ['단위·결제 검사에 같은 결제 원본을 붙인 관찰 재현', recorded, false, mixedUnit],
      ['미해결 항목 한 줄만 다른 검사의 원본을 인용', { ...prose, unresolved: ['기록\r\n  ' + mixedOptional + '\t'] }, !hasRows, mixedOptional],
      ['한 검사 줄에 맞는 원본과 다른 원본이 함께 있음', { ...prose, summary: unit + ' [ev-checkout-blocked]' }, !hasRows],
      ['다음 단계와 본문에서 서로 다른 검사가 같은 원본을 인용', { ...prose, summary: unit,
        nextSteps: ['확인할 항목\n\t' + mixedOptional] }, false, mixedOptional],
      ['범위 밖 검사에 현재 원본을 인용', { ...prose, nextSteps: [outside] }, false, outside],
      ['새로고침으로 정상 데모·반복 인용·자유 서술 복구', recovered, true],
    ];
    for (const [name, summary, available, line] of cases) {
      await t.test(shape + ' 보고서의 검사별 인용 · ' + name, async () => {
        const { screen, file } = await checkSummaryFile(summary, available, { ...options, template, reload: summary === recovered });
        assert.equal(screen.sources.length, 7);
        if (line) {
          assert.equal(screen.text.includes(line), available);
          assert.equal(file.text.includes(line), available);
        }
        if (summary !== recorded) return;
        const boardLink = await page.evaluate(() => document.querySelector('#view a[href="/?pr=42"]')?.textContent ?? null);
        assert.equal(boardLink, options.plain ? '검사 보드 열기' : null);
        t.diagnostic(shape + ' · 잘못된 검사 줄 화면·파일 0건 · 원본 7건 · ' + file.bytes.length + 'B SHA-256 ' + file.hash);
        if (capture && options.header !== null) {
          const dir = join(capture, options.plain ? 'plain' : 'detailed');
          await mkdir(dir, { recursive: true });
          await copyFile(file.path, join(dir, file.name));
          if (!options.plain) {
            await page.viewport(1440, 1050);
            await page.evaluate(async () => { await document.fonts.ready; });
            await page.capture(join(dir, 'summary-unavailable.png'));
          }
        }
      });
    }
    await t.test(shape + ' 보고서에서 원본 없는 검사 줄이 다른 검사 원본을 인용', async () => {
      const checks = board.checks.map(row => row.checkId === 'coverage'
        ? { ...row, reason: 'evidence_missing', evidenceId: null, sourceUrl: null } : row);
      const evidence = template.evidence.filter(source => source.id !== 'ev-coverage');
      const summary = { ...prose, unresolved: ['선택 검사 coverage · 원본 확인 [ev-unit]'],
        evidenceIds: evidence.map(source => source.id) };
      const { screen } = await checkSummaryFile(summary, !hasRows, { ...options,
        board: { ...board, checks }, template: { ...template, evidence } });
      assert.equal(screen.sources.length, 6);
    });
  }
}
