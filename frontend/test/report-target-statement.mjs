import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sourceDialog } from '../../tests/e2e/ci-handoff-screen.mjs';
import { canonicalReviewedAt } from '../src/reviewed-at.mjs';

function targetLine(number, sha, reviewedAt) {
  return `데모 요약 · PR #${number} · SHA ${sha} · ${reviewedAt}`;
}

export async function testReportTargetStatements(t, checkSummaryFile, { board, page, source, requests, browserRequests }) {
  const recording = new URL('../../ops/evidence/product/handoff-citations/re59-before/plain-report.json', import.meta.url);
  const template = JSON.parse(await readFile(recording, 'utf8'));
  const { prNumber, headSha } = template;
  const priorSha = board.history.find(event => event.headSha !== headSha).headSha;
  const stale = targetLine(prNumber, priorSha, board.reviewedAt);
  const current = targetLine(prNumber, headSha, board.reviewedAt);
  const recorded = template.summary;
  assert.ok(recorded.summary.split('\n').includes(stale));
  assert.notEqual(template.generatedAt, board.reviewedAt);
  const restored = { ...recorded, summary: recorded.summary.replace(stale, current) };

  await t.test('대상 줄의 UTC 연도는 0001부터 시작', () => {
    assert.equal(canonicalReviewedAt('0000-01-01T00:00:00Z'), null);
    assert.equal(canonicalReviewedAt('0001-01-01T00:00:00Z'), '0001-01-01T00:00:00.000000Z');
  });

  const preciseSha = 'ab'.repeat(20);
  const preciseBoard = { ...board, pr: { ...board.pr, headSha: preciseSha }, reviewedAt: '2026-01-12T10:06:00.1234Z',
    history: board.history.map(event => event.headSha === headSha ? { ...event, headSha: preciseSha } : event) };
  const generatedAt = '2026-01-12T10:06:00.123401Z';
  const equivalentTime = '2026-01-12T10:06:00.123400Z';
  const preciseLine = targetLine(prNumber, preciseSha, equivalentTime);
  const preciseSummary = { ...restored, summary: restored.summary.replace(current, preciseLine) };
  const output = process.env.QA_SUMMARY_TARGET_CAPTURE_DIR;
  for (const [shape, options] of [
    ['상세', { plain: false }], ['일반 · UTC 헤더', { plain: true }], ['일반 · 보드 대조', { plain: true, header: null }],
  ]) {
    for (const [name, summary, available] of [
      ['이전 SHA 실측 응답', recorded, false], ['같은 주소의 정상 응답 복구', restored, true],
    ]) {
      await t.test(shape + ' 보고서 대상 줄 · ' + name, async () => {
        const { screen, file } = await checkSummaryFile(summary, available, {
          ...options, board, template, submission: source, reload: available,
        });
        assert.equal(screen.sources.length, 7);
        assert.ok(!screen.text.includes(stale) && !file.text.includes(stale));
        if (!available) {
          const start = requests.length;
          const link = `#view section a[data-evidence-id="${source.id}"]`;
          await page.tabTo(link);
          await page.key('Enter');
          const shown = await sourceDialog(page);
          assert.deepEqual([shown.id, shown.facts.PR, shown.facts.SHA], [source.id, '#' + prNumber, headSha]);
          await page.key('Escape');
          await page.waitFor(selector => !document.querySelector('dialog').open && document.activeElement.matches(selector), link);
          const opened = ['GET /api/evidence/' + source.id];
          assert.deepEqual(requests.slice(start), opened);
          assert.deepEqual(browserRequests.slice(start), opened);
          t.diagnostic(shape + ' · 저장까지 원본 GET 0회 · Enter로 ' + source.id + ' GET 1회 · Escape 후 초점 복귀');
        }
        t.diagnostic(shape + ' · ' + screen.mode + ' · 원본 7건 · UTF-8 ' + file.bytes.length + 'B SHA-256 ' + file.hash);
        if (output && !options.plain) {
          const dir = join(output, available ? 'restored' : 'unavailable');
          await mkdir(dir, { recursive: true });
          await copyFile(file.path, join(dir, file.name));
        }
      });
    }

    const preciseOptions = { ...options, board: preciseBoard, template: { ...template, headSha: preciseSha, generatedAt } };
    for (const [problem, wrong, sections = ['summary', 'unresolved', 'nextSteps']] of [
      ['다른 PR', targetLine(prNumber + 1, preciseSha, equivalentTime)],
      ['이전 SHA', targetLine(prNumber, priorSha, equivalentTime)],
      ['판정 기준보다 1µs 뒤인 생성 시각', targetLine(prNumber, preciseSha, generatedAt)],
      ['PR 0', targetLine('0', preciseSha, equivalentTime), ['summary']],
      ['선행 0이 붙은 다른 PR', targetLine('00043', preciseSha, equivalentTime), ['unresolved']],
      ['42로 반올림되는 소수 PR', targetLine('42.0000000000000000001', preciseSha, equivalentTime), ['nextSteps']],
      ['축약 SHA', targetLine(prNumber, preciseSha.slice(0, 7), equivalentTime), ['summary']],
      ['대문자 SHA', targetLine(prNumber, preciseSha.toUpperCase(), equivalentTime), ['unresolved']],
      ['2월 30일', targetLine(prNumber, preciseSha, '2026-02-30T10:06:00Z'), ['summary']],
      ['일곱 자리 소수', targetLine(prNumber, preciseSha, '2026-01-12T10:06:00.1234000Z'), ['nextSteps']],
      ['UTC 오프셋', targetLine(prNumber, preciseSha, '2026-01-12T10:06:00.123400+00:00'), ['unresolved']],
      ['연도 0000', targetLine(prNumber, preciseSha, '0000-01-12T10:06:00Z'), ['nextSteps']],
    ]) {
      for (const section of sections) {
        await t.test(shape + ' 보고서 대상 줄 · ' + section + '의 ' + problem, async () => {
          const summary = { ...preciseSummary, [section]: section === 'summary'
            ? preciseSummary.summary + '\r\n  ' + wrong + '\t' : [...preciseSummary[section], '인계 메모\n  ' + wrong + '\t'] };
          const { screen, file } = await checkSummaryFile(summary, false, preciseOptions);
          assert.ok(!screen.text.includes(wrong) && !file.text.includes(wrong));
        });
      }
    }
    await t.test(shape + ' 보고서 대상 줄 · PR의 선행 0과 같은 순간의 네 자리·여섯 자리 소수', async () => {
      const padded = targetLine('00042', preciseSha, preciseBoard.reviewedAt);
      const summary = { ...preciseSummary, unresolved: [...restored.unresolved, padded], nextSteps: [...restored.nextSteps, preciseLine] };
      await checkSummaryFile(summary, true, preciseOptions);
    });
    await t.test(shape + ' 보고서 대상 줄 · 정각의 0 마이크로초 표기', async () => {
      const zeroFraction = targetLine(prNumber, headSha, board.reviewedAt.replace('Z', '.000000Z'));
      await checkSummaryFile({ ...restored, nextSteps: [zeroFraction] }, true, { ...options, board, template });
    });
    await t.test(shape + ' 보고서 대상 줄 · 독립된 대상 줄이 없는 이전 인계 메모', async () => {
      const impossible = targetLine(prNumber, headSha, '2026-02-30T10:06:00Z');
      const summary = { ...recorded, summary: '이전 메모에 적힌 예시 ' + stale,
        unresolved: [stale + ' 이후 결제 원본을 다시 읽었다.', impossible + ' 표기의 날짜를 정정했다.'],
        nextSteps: ['현재 단위 검사 원본을 확인한다. [ev-unit]'] };
      await checkSummaryFile(summary, true, { ...options, board, template });
    });
  }
}
