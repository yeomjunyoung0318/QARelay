import http from 'node:http';
import https from 'node:https';
import { isReviewedAt } from '../src/reviewed-at.mjs';

const traceparentV00 = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

export function proxyApi(request, response, backendOrigin, path) {
  const target = new URL(backendOrigin);
  const transport = target.protocol === 'https:' ? https : http;
  const headers = { accept: 'application/json' };
  if (request.headers['content-type']) headers['content-type'] = request.headers['content-type'];
  if (request.headers['content-length'] !== undefined) headers['content-length'] = request.headers['content-length'];
  const traceparent = request.headers.traceparent;
  if (isValidTraceparent(traceparent)) headers.traceparent = traceparent;

  const upstream = transport.request(target, {
    method: request.method, path, headers, signal: AbortSignal.timeout(15000),
  }, received => {
    if (received.statusCode >= 300 && received.statusCode < 400) {
      received.resume();
      return sendJson(response, 502, { schemaVersion: 1, error: '백엔드가 다른 주소로 응답했습니다.' });
    }
    const responseHeaders = { 'Content-Type': 'application/json; charset=utf-8' };
    if (request.method === 'GET' && received.statusCode === 200 && /^\/api\/prs\/[1-9]\d*\/handoff(?:\?|$)/.test(path)) {
      const timestamps = received.headersDistinct['qa-reviewed-at'];
      if (timestamps?.length === 1 && isReviewedAt(timestamps[0])) responseHeaders['QA-Reviewed-At'] = timestamps[0];
    }
    response.writeHead(received.statusCode, responseHeaders);
    received.on('error', () => response.destroy());
    received.pipe(response);
  });
  response.on('close', () => upstream.destroy());
  upstream.on('error', error => {
    if (response.destroyed || response.writableEnded) return;
    if (response.headersSent) return response.destroy();
    const timedOut = error.code === 'ABORT_ERR';
    sendJson(response, timedOut ? 504 : 502, {
      schemaVersion: 1,
      error: timedOut ? '백엔드 응답 시간이 초과됐습니다.' : '백엔드에 연결할 수 없습니다.',
    });
  });
  request.on('error', () => upstream.destroy());
  request.pipe(upstream);
}

function isValidTraceparent(value) {
  if (typeof value !== 'string') return false;
  const match = traceparentV00.exec(value);
  if (!match) return false;
  const [, traceId, parentId] = match;
  return traceId !== '0'.repeat(32) && parentId !== '0'.repeat(16);
}

export function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}
