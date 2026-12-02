import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function testCheckStatusStatements(t, checkSummaryFile, board) {
  const recording = new URL('../../ops/evidence/product/handoff-citations/re52-before/plain-report.json', import.meta.url);
  const template = JSON.parse(await readFile(recording, 'utf8'));
  const wrong = '필수 검사 checkout-flow · 통과 [ev-checkout-blocked]';
  const correct = '필수 검사 checkout-flow · 환경 차단 [ev-checkout-blocked]';
  const recorded = template.summary;
  assert.ok(recorded.summary.includes(wrong) && recorded.unresolved.includes(correct));
  const restored = { ...recorded, summary: recorded.summary.replace(wrong, correct) };
  const base = { ...recorded, summary: '백엔드 판정 · 검토 보류', unresolved: [], nextSteps: [] };
  const singleClaims = [
    ['summary', wrong],
    ['unresolved', '필수 검사 unit-tests · 실패'],
    ['nextSteps', '선택 검사 report-format · 건너뜀[ev-report][ev-report]'],
    ['summary', '선택 검사 accessibility · 미실행 [ev-keyboard]'],
    ['unresolved', '선택 검사 browser-compat · 환경 차단 [ev-browser]'],
    ['nextSteps', '선택 검사 coverage · 결과 대기 중 [ev-coverage]'],
    ['summary', '선택 검사 visual · 결과를 알 수 없음 [ev-visual]'],
  ];
  const output = process.env.QA_CHECK_STATUS_CAPTURE_DIR;
  for (const [shape, options, hasRows] of [
    ['상세', { plain: false }, true],
    ['일반 · UTC 헤더 있음', { plain: true }, false],
    ['일반 · 보드 대조', { plain: true, header: null }, true],
  ]) {
    for (const [name, summary, available] of [
      ['결제 결과 오표시 재현', recorded, false], ['같은 주소의 정상 응답 복구', restored, true],
    ]) {
      await t.test(shape + ' 보고서의 검사 결과 서술 · ' + name, async () => {
        const { screen, file } = await checkSummaryFile(summary, available, { ...options, template, reload: available });
        assert.equal(screen.sources.length, 7);
        assert.ok(!screen.text.includes(wrong) && !file.text.includes(wrong));
        assert.equal(screen.text.includes(correct), available);
        assert.equal(file.text.includes(correct), available);
        t.diagnostic(shape + ' · ' + screen.mode + ' · 원본 7건 · 오표시 화면·파일 0건 · UTF-8 ' + file.bytes.length + 'B SHA-256 ' + file.hash);
        if (output && !options.plain) {
          const dir = join(output, available ? 'restored' : 'unavailable');
          await mkdir(dir, { recursive: true });
          await copyFile(file.path, join(dir, file.name));
        }
      });
    }
    for (const [section, line] of singleClaims) {
      await t.test(shape + ' 보고서의 검사 결과 서술 · 단일 상태 ' + line, async () => {
        const text = '인계 메모\r\n \t' + line + '  ';
        const summary = { ...base, [section]: section === 'summary' ? text : [text] };
        const { screen, file } = await checkSummaryFile(summary, !hasRows, { ...options, template });
        assert.equal(screen.text.includes(line), !hasRows);
        assert.equal(file.text.includes(line), !hasRows);
      });
    }
    await t.test(shape + ' 보고서의 검사 결과 서술 · 인용 없는 같은 검사의 서로 다른 상태', async () => {
      const summary = { ...base, summary: '필수 검사 checkout-flow · 통과',
        nextSteps: ['인계 메모\n\t필수 검사 checkout-flow · 환경 차단  '] };
      await checkSummaryFile(summary, false, { ...options, template });
    });
    await t.test(shape + ' 보고서의 검사 결과 서술 · 반복한 같은 상태와 자유 설명·조치', async () => {
      const summary = { ...base, summary: correct + '[ev-checkout-blocked]\n' + correct,
        unresolved: ['필수 검사 checkout-flow · 환경 차단'],
        nextSteps: ['필수 검사 checkout-flow · 원본에서 실패한 항목을 확인하세요. [ev-checkout-blocked]',
          '필수 검사 checkout-flow · 통과 [ev-checkout-blocked] 여부를 원본에서 확인하세요.',
          '선택 검사 visual · 결과 대기 중인 회차를 확인하세요.', '인용 없는 인계 메모'] };
      await checkSummaryFile(summary, true, { ...options, template });
    });
    await t.test(shape + ' 보고서의 검사 결과 서술 · 원본 없는 검사의 기록과 실행 근거 확보 안내', async () => {
      const checks = board.checks.map(row => row.checkId === 'browser-compat'
        ? { ...row, reason: 'missing_event', attempt: null, evidenceId: null, sourceUrl: null } : row);
      const evidence = template.evidence.filter(source => source.id !== 'ev-browser');
      const summary = { ...base, evidenceIds: [], summary: '선택 검사 browser-compat · 기록상 미실행. 실행 근거가 없어 결과를 알 수 없음',
        nextSteps: ['browser-compat · 같은 SHA의 개별 검사 원본을 확보하세요.'] };
      const { screen } = await checkSummaryFile(summary, true, { ...options,
        board: { ...board, checks, history: board.history.filter(event => event.evidenceId !== 'ev-browser') },
        template: { ...template, evidence } });
      assert.equal(screen.sources.length, 6);
    });
  }
}
