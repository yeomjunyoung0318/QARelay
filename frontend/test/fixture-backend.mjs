import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { hasExactFields, isCommitSha } from '../src/api.mjs';

const examples = new URL('../../contracts/examples/', import.meta.url);
const readExample = async name => JSON.parse(await readFile(new URL(name, examples), 'utf8'));

// 두 회차의 계약 예제만 돌려준다. 제품의 이벤트 검증·검토 정책은 백엔드 테스트에서 실행한다.
export async function readFixtureRounds({ sampleText, requiredSkip = false } = {}) {
  const [initial, initialReport, demo] = await Promise.all([
    readExample('board.json'), readExample('handoff.json'), readExample('demo.json'),
  ]);
  if (sampleText) initial.pr.title = sampleText;
  if (requiredSkip) {
    initial.pr.requiredChecks.push('accessibility');
    initial.checks.find(check => check.checkId === 'accessibility').required = true;
    initialReport.summary.summary = '필수로 지정한 키보드 검사를 이번 회차에서 건너뛰었다.';
  }
  const after = structuredClone(initial);
  const afterReport = structuredClone(initialReport);
  const rerun = demo.rerunEvents[0];
  const row = after.checks.find(check => check.checkId === rerun.checkId);
  const oldEvidence = row.evidenceId;
  Object.assign(row, {
    status: rerun.status, attempt: rerun.attempt,
    evidenceId: rerun.evidenceId, sourceUrl: '/api/evidence/' + rerun.evidenceId,
  });
  after.history.push(rerun);
  after.reviewState = afterReport.reviewState = requiredSkip ? 'on_hold' : 'reviewable';
  after.reviewedAt = afterReport.generatedAt = rerun.observedAt;
  afterReport.unverified = afterReport.unverified.filter(check => check !== rerun.checkId);
  Object.assign(afterReport.evidence.find(source => source.id === oldEvidence), {
    id: row.evidenceId, sourceUrl: row.sourceUrl,
  });
  Object.assign(afterReport.summary, {
    summary: '합성 결제 흐름의 두 번째 시도가 통과했다.',
    unresolved: ['선택 검사인 보고서 날짜 형식 검사가 실패했다.'],
    nextSteps: ['보고서 날짜 형식 검사의 원본을 확인한다.'],
    evidenceIds: [rerun.evidenceId, 'ev-report'],
  });
  return { initial, after, initialReport, afterReport };
}

export function checkOverviewFixture({ history, ...board }) {
  return { ...board, historyEventIds: history.map(event => event.eventId) };
}

export async function readRecordedPr48Board() {
  const archive = new URL('../../ops/evidence/observability/board-transfer-browser/measured/pr48-board.json.gz', import.meta.url);
  const raw = gunzipSync(await readFile(archive));
  return { raw, board: JSON.parse(raw) };
}

async function rerunStatus(request, headSha) {
  let condition;
  try {
    const body = await text(request);
    if (!body) return 200;
    condition = JSON.parse(body);
  } catch { return 400; }
  if (hasExactFields(condition, [])) return 200;
  if (!hasExactFields(condition, ['expectedHeadSha']) || !isCommitSha(condition.expectedHeadSha)) return 400;
  return condition.expectedHeadSha === headSha ? 200 : 412;
}

export async function createFixtureBackend({ noSummary = false, missingEvidence, sampleText, requiredSkip = false } = {}) {
  const { initial, after, initialReport, afterReport } = await readFixtureRounds({ sampleText, requiredSkip });
  let rerunApplied = false;
  const prPath = '/api/prs/' + initial.pr.number;
  return createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(body));
    };
    const { pathname: path, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const include = searchParams.getAll('include');
    const withChecks = include.length === 1 && include[0] === 'checks';
    if (request.method === 'POST' && path === `/api/demo/prs/${initial.pr.number}/rerun`) {
      const status = await rerunStatus(request, initial.pr.headSha);
      if (status !== 200) return send(status, { schemaVersion: 1, error: status === 412 ? '대상 커밋 변경' : '잘못된 재실행 조건' });
      rerunApplied = true;
      return send(200, withChecks ? checkOverviewFixture(after) : after);
    }
    if (request.method === 'GET') {
      if (path === '/api/prs') return send(200, { schemaVersion: 1, prs: [initial.pr] });
      if (path === prPath) {
        const board = rerunApplied ? after : initial;
        return send(200, withChecks ? checkOverviewFixture(board) : board);
      }
      if (path === prPath + '/handoff') {
        const board = rerunApplied ? after : initial;
        const currentReport = rerunApplied ? afterReport : initialReport;
        const report = noSummary ? { ...currentReport, summaryMode: 'unavailable', summary: null } : currentReport;
        response.setHeader('QA-Reviewed-At', board.reviewedAt);
        return send(200, withChecks ?
          { schemaVersion: 1, report, checks: board.checks } : report);
      }
      const match = /^\/api\/evidence\/([a-z0-9][a-z0-9_-]{0,63})$/.exec(path);
      if (match && match[1] !== missingEvidence) {
        try {
          const evidence = await readExample('evidence/' + match[1] + '.json');
          if (sampleText) evidence.message = sampleText;
          return send(200, evidence);
        } catch (error) {
          if (error.code !== 'ENOENT') return send(500, { schemaVersion: 1, error: '예제 읽기 실패' });
        }
      }
    }
    send(404, { schemaVersion: 1, error: '예제에 없는 리소스입니다.' });
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await createFixtureBackend({
    noSummary: process.argv.includes('--no-summary'),
    requiredSkip: process.argv.includes('--required-skip'),
    missingEvidence: process.argv.find(arg => arg.startsWith('--missing='))?.slice('--missing='.length),
    sampleText: process.argv.includes('--literal-text') ? '<em>합성 텍스트</em>' : undefined,
  });
  const port = Number(process.env.QA_BACKEND_PORT ?? 4310);
  server.listen(port, '127.0.0.1', () => console.log(`QA Relay test fixture http://127.0.0.1:${port}`));
}
