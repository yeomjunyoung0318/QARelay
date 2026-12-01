import { verifiedEvidencePath } from '../../api.mjs';
import { checkStates } from '../../presentation.mjs';
import { checkRowLabels } from '../pr-checks/check-results.mjs';

export function saveReportFile({ report, reviewedAt, metadata, checks, sources, summary }) {
  const lines = ['QA Relay 인수인계 보고서', '', ...metadata, '', '검사별 결과'];
  if (Array.isArray(checks)) {
    for (const row of checks) {
      const { scope, reason, attempt, sourceNotice } = checkRowLabels(row);
      const [status] = checkStates.get(row.status) ?? checkStates.get('unknown');
      const source = sourceNotice || sourceText(row.evidenceId, row.sourceUrl);
      lines.push('- ' + [row.checkId, scope, status, reason, attempt, source].filter(Boolean).join(' · '));
    }
    if (!checks.length) lines.push('보고서에 포함된 검사가 없습니다.');
  } else {
    lines.push('검사별 상세 미제공', '', '원본 근거',
      ...list([...sources].map(([id, path]) => sourceText(id, path)), '연결된 원본 없음'));
  }
  if (summary) {
    lines.push('', '데모 요약', summary.summary, '', '미해결 항목', ...list(summary.unresolved, '미해결 항목 없음'),
      '', '다음 단계', ...list(summary.nextSteps, '제시된 다음 단계 없음'),
      '', '인용 근거', ...list(summary.evidenceIds.map(id => sourceText(id, sources.get(id))), '연결된 원본 없음'));
  } else {
    lines.push('', '요약 미제공');
  }

  const text = lines.join('\n').replace(/\r\n|\r|\n/g, '\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `qa-relay-pr-${report.prNumber}-${report.headSha}-${reviewedAt.replace(/[-:]/g, '')}.txt`;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function list(items, empty) {
  return items.length ? items.map(item => '- ' + item) : [empty];
}

function sourceText(id, sourceUrl) {
  const path = verifiedEvidencePath(id, sourceUrl);
  return path ? `${id} (${path})` : '원본 없음';
}
