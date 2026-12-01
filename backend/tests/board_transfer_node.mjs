import http from 'node:http';
import { createHash } from 'node:crypto';

const port = Number(process.argv[2]);
const large = '/api/prs/48';
const rerun = '/api/demo/prs/48/rerun';

async function read(sample, method, path) {
  const started = performance.now();
  const elapsed = () => Math.round((performance.now() - started) * 100) / 100;
  const result = { sample, method, path, received: 0 };
  const chunks = [];
  await new Promise(resolve => {
    function finish(terminal) {
      if (result.terminal) return;
      result.terminal = terminal;
      result.clientMs = elapsed();
      resolve();
    }
    const request = http.request({
      hostname: '127.0.0.1', port, method, path, signal: AbortSignal.timeout(5000),
    }, response => {
      result.status = response.statusCode;
      result.length = Number(response.headers['content-length']);
      response.on('data', chunk => {
        chunks.push(chunk);
        result.received += chunk.length;
        result.lastDataMs = elapsed();
      });
      response.on('error', error => finish(error.code));
      response.on('end', () => {
        result.httpComplete = response.complete;
        if (!response.complete || result.length !== result.received) return finish('incomplete');
        const body = Buffer.concat(chunks);
        try {
          const document = JSON.parse(body);
          result.rows = document.history?.length;
          if (path.startsWith('/api/evidence/')) result.original = document.id;
          result.sha256 = createHash('sha256').update(body).digest('hex');
          finish('complete');
        } catch {
          finish('invalid_json');
        }
      });
    });
    request.on('error', error => finish(error.code));
    request.end();
  });
  return result;
}

const rows = [];
for (let i = 0; i < 6; i++) {
  const post = i % 2 === 1;
  rows.push(await read(`serial-${i + 1}`, post ? 'POST' : 'GET', post ? rerun : large));
}
rows.push(...await Promise.all([
  read('concurrent-1', 'GET', large), read('concurrent-2', 'GET', '/api/prs/49'), read('concurrent-3', 'GET', large),
]));
rows.push(await read('original', 'GET', '/api/evidence/ev-48-1-0-2'));
console.log(JSON.stringify(rows));
