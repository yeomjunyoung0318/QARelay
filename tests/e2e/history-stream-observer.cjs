// 측정용 프론트 프로세스에서 PR 48 한 경로의 바이트·완료 이벤트만 기록한다.
const { appendFileSync } = require('node:fs');
const http = require('node:http');
const { syncBuiltinESMExports } = require('node:module');

const filename = process.env.QA_TEST_PROXY_TRACE;
const boardPath = '/api/prs/48';
const start = performance.now();
function record(direction, event, fields) {
  appendFileSync(filename, JSON.stringify({
    ms: Math.round((performance.now() - start) * 10) / 10, direction, event, ...fields,
  }) + '\n');
}

const request = http.request;
http.request = function (...args) {
  const outgoing = request.apply(this, args);
  if (outgoing.path !== boardPath) return outgoing;
  let bytes = 0, chunks = 0;
  outgoing.on('response', received => {
    record('backend-to-proxy', 'headers', { status: received.statusCode, length: received.headers['content-length'] });
    received.on('data', chunk => { bytes += chunk.length; chunks++; });
    for (const event of ['end', 'aborted', 'error', 'close']) received.once(event, error => {
      record('backend-to-proxy', event, { bytes, chunks, complete: received.complete, code: error?.code });
    });
  });
  outgoing.once('error', error => record('backend-to-proxy', 'request-error', { bytes, chunks, code: error.code }));
  return outgoing;
};

const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  server.prependListener('request', (incoming, response) => {
    if (incoming.url !== boardPath) return;
    let bytes = 0, writes = 0, paused = 0, drains = 0;
    const write = response.write;
    response.write = function (chunk, ...rest) {
      bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      writes++;
      const ready = write.call(this, chunk, ...rest);
      if (!ready) paused++;
      return ready;
    };
    response.on('drain', () => { drains++; });
    const observe = event => record('proxy-to-browser', event, {
      bytes, writes, paused, drains, pendingBytes: response.writableLength, finished: response.writableFinished,
    });
    const checkpoint = setTimeout(() => observe('three-seconds'), 3000);
    checkpoint.unref();
    response.once('finish', () => observe('finish'));
    response.once('close', () => { clearTimeout(checkpoint); observe('close'); });
  });
  return server;
};
syncBuiltinESMExports();
