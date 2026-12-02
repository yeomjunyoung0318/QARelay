import { CheckRankFormatError, isPositiveRank, reviveCheckRank } from './check-rank.mjs';

export async function requestJson(path, options, reviver) {
  return (await requestJsonResponse(path, options, reviver)).value;
}

export async function requestJsonResponse(path, options, reviver = reviveCheckRank) {
  let response;
  try {
    response = await fetch(path, { cache: 'no-store', ...options });
  } catch {
    throw new Error('서버에 연결할 수 없습니다.');
  }
  if (!response.ok) {
    const messages = {
      404: '요청한 자료를 찾을 수 없습니다.',
      409: '기록이 충돌했습니다. 보드를 다시 확인하세요.',
      502: '백엔드에 연결할 수 없습니다.',
      504: '백엔드 응답 시간이 초과됐습니다.',
    };
    const error = new Error(`${messages[response.status] ?? '요청을 처리하지 못했습니다.'} (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  let value;
  try {
    value = reviver ? JSON.parse(await response.text(), reviver) : await response.json();
  } catch (error) {
    if (error instanceof CheckRankFormatError) throw error;
    throw new Error('서버의 JSON 응답을 읽을 수 없습니다.');
  }
  if (value?.schemaVersion !== 1) throw new Error('지원하는 v1 응답 형식을 확인할 수 없습니다.');
  return { value, headers: response.headers };
}

export function boardUrl(number, view = 'checks', { scope = 'all', status = 'all' } = {}) {
  const params = new URLSearchParams({ pr: String(number) });
  if (view === 'checks') {
    if (scope !== 'all') params.set('scope', scope);
    if (status !== 'all') params.set('status', status);
  } else {
    params.set('view', view);
  }
  return '/?' + params;
}

function validSubmittedAttempt(headSha, checkId, attempt) {
  return isCommitSha(headSha) && isIdentifier(checkId) && isPositiveRank(attempt);
}

export function submittedHistoryUrl(pr, checkId, attempt) {
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || !validSubmittedAttempt(pr.headSha, checkId, attempt)) return null;
  return boardUrl(pr.number, 'history') + '&' + new URLSearchParams({ headSha: pr.headSha, checkId, attempt });
}

export function readSubmittedAttempt(params, prNumber) {
  const keys = ['headSha', 'checkId', 'attempt'];
  // 불완전한 주소에서 다른 시도를 보여 주지 않도록 전체 이력(undefined)과 잘못된 대상(null)을 구분한다.
  if (!keys.some(key => params.has(key))) return undefined;
  const headSha = params.get('headSha'), checkId = params.get('checkId');
  const attempt = params.get('attempt');
  if (['pr', ...keys].some(key => params.getAll(key).length !== 1) || params.get('pr') !== String(prNumber) ||
      !validSubmittedAttempt(headSha, checkId, attempt)) return null;
  return { headSha, checkId, attempt };
}

export function evidencePath(id) {
  return isIdentifier(id) ? '/api/evidence/' + id : null;
}

export function verifiedEvidencePath(id, sourceUrl) {
  const path = evidencePath(id);
  return path === sourceUrl ? path : null;
}

export function isIdentifier(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
}

export function hasExactFields(record, fields) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

export function isCommitSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}
