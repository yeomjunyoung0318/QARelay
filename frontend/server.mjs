import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { proxyApi, sendJson } from './transport/backend-proxy.mjs';
import { readSettings } from './transport/settings.mjs';

const { port, backendOrigin } = readSettings(process.env);
const publicRoot = new URL('./src/', import.meta.url);
const mediaTypes = { html: 'text/html', mjs: 'text/javascript', css: 'text/css' };

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'",
    "img-src 'self' data:", "connect-src 'self'", "form-action 'self'",
    "base-uri 'none'", "frame-ancestors 'none'",
  ].join('; '));

  try {
    if (!request.url.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
      return sendJson(response, 400, { schemaVersion: 1, error: '잘못된 요청 경로입니다.' });
    }
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      return proxyApi(request, response, backendOrigin, url.pathname + url.search);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      return sendJson(response, 405, { schemaVersion: 1, error: '지원하지 않는 메서드입니다.' });
    }
    if (url.pathname === '/health') return sendJson(response, 200, { status: 'ok' });

    const asset = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.(html|mjs|css)$/.test(asset)) {
      return sendJson(response, 404, { schemaVersion: 1, error: '파일을 찾을 수 없습니다.' });
    }
    const contents = await readFile(new URL(asset.slice(1), publicRoot));
    response.writeHead(200, { 'Content-Type': mediaTypes[asset.split('.').pop()] + '; charset=utf-8' });
    response.end(contents);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return sendJson(response, 404, { schemaVersion: 1, error: '파일을 찾을 수 없습니다.' });
    }
    sendJson(response, 500, { schemaVersion: 1, error: '프론트 요청을 처리하지 못했습니다.' });
  }
});

server.on('error', error => {
  console.error('프론트 서버 시작 실패', error.code);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log(`QA Relay frontend http://127.0.0.1:${port}`));
