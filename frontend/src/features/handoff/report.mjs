import { boardUrl, isCommitSha, isIdentifier, verifiedEvidencePath } from '../../api.mjs';
import { commitSha, element, evidenceLink, facts, formatUtc, reviewBadge, reviewStates, viewTitle } from '../../presentation.mjs';
import { canonicalReviewedAt } from '../../reviewed-at.mjs';
import { createCheckTable } from '../pr-checks/check-results.mjs';
import { saveReportFile } from './save-report.mjs';

const citationPattern = /\[([^\[\]]+)\]/g;
const reviewLinePrefix = '백엔드 판정 · ';
const targetLinePattern = /^데모 요약 · PR #([1-9]\d*) · SHA (\S+) · (\S+)$/;
const checkLinePattern = /^(?:필수|선택) 검사 (\S+) · (.*)$/s;
const demoStatusByLabel = new Map([
  ['통과', 'passed'],
  ['실패', 'failed'],
  ['건너뜀', 'skipped'],
  ['미실행', 'not_run'],
  ['환경 차단', 'environment_blocked'],
  ['결과 대기 중', 'pending'],
  ['결과를 알 수 없음', 'unknown'],
]);

export function renderHandoff(container, report, reviewedAt, checks, fallbackChecks) {
  const sources = new Map(report.evidence.map(source => [source.id, source.sourceUrl]));
  const summary = displayableSummary(report, reviewedAt, sources, checks ?? fallbackChecks);
  const fields = [
    ['대상 PR', `#${report.prNumber}`], ['결과 기준 SHA', commitSha(report.headSha)],
    ['판정 기준 시각', formatUtc(reviewedAt)], ['생성 시각', formatUtc(report.generatedAt)],
    ['검토 상태', reviewBadge(report.reviewState)], ['검사 범위', report.scope.join(', ') || '없음'],
    ['미확인 검사', report.unverified.join(', ') || '없음'],
  ];
  const save = element('button', 'btn btn-sm btn-outline-primary', '보고서 저장');
  save.type = 'button';
  save.id = 'save-report';
  save.addEventListener('click', () => {
    if (!save.isConnected) return;
    const metadata = fields.map(([label, value]) => `${label} ${value.textContent ?? value}`);
    saveReportFile({ report, reviewedAt, metadata, checks, sources, summary });
  });
  const summaryCard = element('section', 'card card-body');
  const summaryMode = summary ? '데모 요약' : '요약 미제공';
  summaryCard.append(element('h3', 'h6 fw-semibold mb-3', summaryMode));
  if (summary) {
    summaryCard.append(element('p', 'summary-text', textWithCitations(summary.summary, sources)),
      element('h4', 'h6 mb-1', '미해결 항목'), summaryList(summary.unresolved, '미해결 항목 없음', sources),
      element('h4', 'h6 mb-1', '다음 단계'), summaryList(summary.nextSteps, '제시된 다음 단계 없음', sources),
      element('h4', 'h6 mb-2', '인용 근거'), sourceList(summary.evidenceIds, sources));
  } else {
    summaryCard.append(element('p', 'mb-0 text-body-secondary', '요약 없이 검사 범위와 원본 근거를 확인할 수 있습니다.'));
  }

  container.replaceChildren(element('div', 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-3',
    viewTitle('인수인계 보고서'), save),
    element('div', 'row g-3',
      element('div', 'col-xl-6', element('section', 'card card-body',
        element('h3', 'h6 fw-semibold mb-3', '보고서 기준'),
        facts(fields),
        ...reportEvidence(report, sources, checks))),
      element('div', 'col-xl-6', summaryCard)));
}

function reportEvidence(report, sources, checks) {
  const detailed = Array.isArray(checks);
  const heading = element('h4', 'h6 border-top pt-3 mt-3', detailed ? '검사별 결과' : '원본 근거');
  if (detailed) {
    const pr = { number: report.prNumber, headSha: report.headSha };
    return [heading, checks.length ? createCheckTable('보고서 검사별 결과', checks, pr) :
      element('p', 'small text-body-secondary mb-0', '보고서에 포함된 검사가 없습니다.')];
  }
  const board = element('a', 'small align-self-start mt-3', '검사 보드 열기');
  board.href = boardUrl(report.prNumber);
  return [heading, sourceList([...sources.keys()], sources), board];
}

function displayableSummary(report, reviewedAt, sources, checks) {
  const summary = report.summary;
  if (report.summaryMode !== 'demo' || summary?.schemaVersion !== 1 || summary.mode !== 'demo' ||
      typeof summary.summary !== 'string') return null;
  if (![summary.unresolved, summary.nextSteps, summary.evidenceIds].every(items =>
    Array.isArray(items) && items.every(item => typeof item === 'string'))) return null;
  if (!summary.evidenceIds.every(id => verifiedEvidencePath(id, sources.get(id)))) return null;
  const declaredIds = new Set(summary.evidenceIds);
  const sections = [summary.summary, ...summary.unresolved, ...summary.nextSteps].join('\n');
  for (const [, id] of sections.matchAll(citationPattern)) {
    if (!declaredIds.has(id)) return null;
  }
  const reviewLabel = reviewStates.get(report.reviewState)?.[0];
  if (!reviewLabel) return null;
  const expectedLine = reviewLinePrefix + reviewLabel;
  const reviewInstant = canonicalReviewedAt(reviewedAt);
  const scope = new Set(report.scope);
  const checkBySource = new Map();
  const statusByCheck = new Map();
  for (const { checkId, evidenceId, status } of checks ?? []) {
    statusByCheck.set(checkId, status);
    if (evidenceId !== null) checkBySource.set(evidenceId, checkId);
  }
  for (const rawLine of sections.split('\n')) {
    const line = rawLine.trim();
    if (!matchesReportTarget(line, report, reviewInstant)) return null;
    if (line.startsWith(reviewLinePrefix) && line !== expectedLine) return null;
    const [, checkId, description] = checkLinePattern.exec(line) ?? [];
    if (!isIdentifier(checkId)) continue;
    const status = statedCheckStatus(description);
    if (status) {
      // 검사행이 없는 일반 보고서에서는 같은 검사의 상태 줄끼리 대조한다.
      if (!checks && !statusByCheck.has(checkId)) statusByCheck.set(checkId, status);
      if (!scope.has(checkId) || statusByCheck.get(checkId) !== status) return null;
    }
    for (const [, id] of line.matchAll(citationPattern)) {
      // 검사행이 없는 일반 보고서에서는 표준 줄끼리 같은 원본의 귀속을 대조한다.
      if (!checks && !checkBySource.has(id)) checkBySource.set(id, checkId);
      if (!scope.has(checkId) || checkBySource.get(id) !== checkId) return null;
    }
  }
  return summary;
}

function matchesReportTarget(line, report, reviewInstant) {
  const target = targetLinePattern.exec(line);
  if (!target) return true;
  const [, number, sha, time] = target;
  const instant = canonicalReviewedAt(time);
  if (!isCommitSha(sha) || instant === null) return true;
  return number === String(report.prNumber) && sha === report.headSha && instant === reviewInstant;
}

function statedCheckStatus(description) {
  const [label] = description.split('[', 1);
  const status = demoStatusByLabel.get(label.trim());
  const suffix = description.slice(label.length);
  if (status && suffix.replace(citationPattern, '').trim() === '') return status;
}

function textWithCitations(text, sources) {
  const content = document.createDocumentFragment();
  let start = 0;
  for (const match of text.matchAll(citationPattern)) {
    const [label, id] = match;
    content.append(text.slice(start, match.index), evidenceLink(id, sources.get(id), label));
    start = match.index + label.length;
  }
  content.append(text.slice(start));
  return content;
}

function summaryList(items, empty, sources) {
  if (!items.length) return element('p', 'small text-body-secondary', empty);
  return element('ul', 'small ps-3', ...items.map(text => element('li', 'summary-text', textWithCitations(text, sources))));
}

function sourceList(ids, sources) {
  if (!ids.length) return element('p', 'small text-body-secondary mb-0', '연결된 원본 없음');
  return element('ul', 'list-unstyled d-flex flex-wrap gap-2 mb-0', ...ids.map(id =>
    element('li', 'bg-body-tertiary rounded px-2 py-1', evidenceLink(id, sources.get(id)))));
}
