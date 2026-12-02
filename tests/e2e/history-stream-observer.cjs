// 격리 프론트에서 PR 48의 보드·재실행 응답을 바꾸지 않고 두 스트림의 완료와 본문을 대조한다.
const { createHash } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const http = require('node:http');
const { syncBuiltinESMExports } = require('node:module');

const filename = process.env.QA_TEST_PROXY_TRACE;
function boardRoute(method, path) {
  return (method === 'GET' && path === '/api/prs/48') || (method === 'POST' && path === '/api/demo/prs/48/rerun');
}
const start = performance.now();
function record(method, path, direction, event, fields) {
  appendFileSync(filename, JSON.stringify({
    ms: Math.round((performance.now() - start) * 10) / 10, method, path, direction, event, ...fields,
  }) + '\n');
}

const request = http.request;
http.request = function (...args) {
  const outgoing = request.apply(this, args);
  const { method, path } = outgoing;
  if (!boardRoute(method, path)) return outgoing;
  const hash = createHash('sha256');
  let bytes = 0, chunks = 0;
  outgoing.on('response', received => {
    record(method, path, 'backend-to-proxy', 'headers', { status: received.statusCode, length: received.headers['content-length'] });
    received.on('data', chunk => { hash.update(chunk); bytes += chunk.length; chunks++; });
    for (const event of ['end', 'aborted', 'error', 'close']) received.once(event, error => {
      record(method, path, 'backend-to-proxy', event, {
        bytes, chunks, sha256: hash.copy().digest('hex'), complete: received.complete, code: error?.code,
      });
    });
  });
  outgoing.once('error', error => record(method, path, 'backend-to-proxy', 'request-error', {
    bytes, chunks, sha256: hash.copy().digest('hex'), code: error.code,
  }));
  return outgoing;
};

const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  server.prependListener('request', (incoming, response) => {
    const { method, url: path } = incoming;
    if (!boardRoute(method, path)) return;
    const hash = createHash('sha256');
    let bytes = 0, writes = 0, paused = 0, drains = 0;
    function count(chunk, encoding) {
      if (chunk == null || typeof chunk === 'function') return;
      const body = typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8') : chunk;
      bytes += body.byteLength;
      hash.update(body);
      writes++;
    }
    const write = response.write;
    response.write = function (chunk, ...rest) {
      const ready = write.call(this, chunk, ...rest);
      count(chunk, rest[0]);
      if (!ready) paused++;
      return ready;
    };
    const end = response.end;
    response.end = function (chunk, ...rest) {
      count(chunk, rest[0]);
      return end.call(this, chunk, ...rest);
    };
    response.on('drain', () => { drains++; });
    const observe = event => record(method, path, 'proxy-to-browser', event, {
      bytes, writes, paused, drains, sha256: hash.copy().digest('hex'), status: response.statusCode,
      pendingBytes: response.writableLength, finished: response.writableFinished,
    });
    const checkpoint = setTimeout(() => observe('three-seconds'), 3000);
    checkpoint.unref();
    response.once('finish', () => observe('finish'));
    response.once('close', () => { clearTimeout(checkpoint); observe('close'); });
  });
  return server;
};
syncBuiltinESMExports();
