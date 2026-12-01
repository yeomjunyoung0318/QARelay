import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const LOOPBACK = '127.0.0.1';
export const loadJson = async path => JSON.parse(await readFile(path, 'utf8'));
export const roundMs = value => Math.round(value * 10) / 10;

export function command(file, args, cwd) {
  return execFileSync(file, args, { cwd, windowsHide: true, timeout: 30000, encoding: 'utf8' }).trim();
}

export async function exportProduct(repo, scratch, target = 'HEAD', extraPaths = []) {
  const sha = command('git', ['rev-parse', '--verify', target + '^{commit}'], repo);
  const archive = join(scratch, 'product.tar');
  const source = join(scratch, 'source');
  await mkdir(source);
  command('git', ['archive', '--format=tar', '--output=' + archive, sha, 'frontend', 'backend',
    'ai-server', 'contracts', 'ops/run_demo.py', ...extraPaths], repo);
  command('tar.exe', ['-xf', archive, '-C', source], repo);
  return { sha, source };
}

async function allocatePorts() {
  const reservations = [];
  const ports = {};
  try {
    for (const name of ['frontend', 'backend', 'ai']) {
      const server = createServer();
      await new Promise((resolve, reject) => server.once('error', reject).listen(0, LOOPBACK, resolve));
      reservations.push(server);
      ports[name] = server.address().port;
    }
    return ports;
  } finally {
    await Promise.all(reservations.map(server => new Promise(resolve => server.close(resolve))));
  }
}

export function launch(file, args, options) {
  const processHandle = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const lines = [];
  const collect = chunk => { if (lines.length < 128) lines.push(chunk.toString('utf8')); };
  processHandle.stdout.on('data', collect);
  processHandle.stderr.on('data', collect);
  const closed = new Promise(resolve => {
    processHandle.once('error', error => { lines.push(error.message); resolve(-1); });
    processHandle.once('close', resolve);
  });
  return { processHandle, closed, output: () => lines.join('') };
}

export async function within(promise, ms, message) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timeout); }
}

export async function stopTree(child) {
  const proc = child.processHandle;
  if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
    // 런처와 브라우저의 자식도 이 실행이 소유한 PID 트리 안에서 종료한다.
    try { command('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F']); }
    catch (error) { if (proc.exitCode === null && proc.signalCode === null) throw error; }
  }
  await within(child.closed, 5000, '자식 프로세스 종료 시간 초과');
}

export async function assertPortsClosed(ports) {
  for (const port of Object.values(ports)) {
    const server = createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, LOOPBACK, resolve));
    await new Promise(resolve => server.close(resolve));
  }
  return ports;
}

export class LocalProduct {
  constructor(run, group) {
    this.run = run;
    this.group = group;
    this.dir = join(run.scratch, group);
    this.evidence = join(this.dir, 'evidence');
    this.children = new Map();
  }

  async prepare() {
    await mkdir(this.dir);
    await cp(join(this.run.source, 'contracts/examples/evidence'), this.evidence, { recursive: true });
    this.ports = await allocatePorts();
    this.origin = {};
    for (const [name, port] of Object.entries(this.ports)) this.origin[name] = 'http://' + LOOPBACK + ':' + port;
    this.env = { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
      QA_DB_PATH: join(this.dir, 'events.sqlite3'), QA_EVIDENCE_DIR: this.evidence,
      QA_FRONTEND_PORT: String(this.ports.frontend), QA_BACKEND_PORT: String(this.ports.backend),
      QA_AI_PORT: String(this.ports.ai), QA_AI_URL: this.origin.ai, QA_AI_TIMEOUT_MS: '1000',
      QA_BACKEND_URL: this.origin.backend };
  }

  async start(name, { entry, stdin = 'ignore' } = {}) {
    entry ??= { ai: 'ai-server/server.py', backend: 'backend/server.py', frontend: 'frontend/server.mjs' }[name];
    const child = launch(name === 'frontend' ? process.execPath : this.run.python, [entry], {
      cwd: name === 'backend' && this.backendSource ? this.backendSource : this.run.source,
      env: this.env, stdio: [stdin, 'pipe', 'pipe'],
    });
    this.children.set(name, child);
    for (const end = performance.now() + 10000; performance.now() < end;) {
      if (child.processHandle.exitCode !== null || !child.processHandle.pid) break;
      try {
        const res = await fetch(this.origin[name] + '/health', { signal: AbortSignal.timeout(500) });
        if (res.status === 200 && (await res.json()).status === 'ok') {
          const pid = child.processHandle.pid;
          // 포트 예약 해제와 기동 사이에 다른 프로세스가 먼저 바인딩한 경우를 구분한다.
          const rows = command('netstat.exe', ['-ano', '-p', 'tcp']).split(/\r?\n/);
          const endpoint = LOOPBACK + ':' + this.ports[name];
          const owned = rows.some(row => {
            const columns = row.trim().split(/\s+/);
            return columns[1] === endpoint && columns[2] === '0.0.0.0:0' && columns.at(-1) === String(pid);
          });
          assert.ok(owned, name + ' 포트의 실제 리스너 PID가 다릅니다.');
          return pid;
        }
      } catch (error) {
        if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
      }
      await pause(50);
    }
    throw new Error(name + ' 준비 실패 ' + child.output());
  }

  async startServices() {
    await this.prepare();
    const pids = {};
    for (const name of ['ai', 'backend', 'frontend']) pids[name] = await this.start(name);
    return { ports: this.ports, pids };
  }

  async stop(name) {
    const child = this.children.get(name);
    if (child) {
      await stopTree(child);
      this.children.delete(name);
    }
  }

  async close() {
    if (this.closed) return;
    const stopped = await Promise.allSettled([...this.children.keys()].map(name => this.stop(name)));
    for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    if (this.ports) await assertPortsClosed(this.ports);
    this.closed = true;
    return this.ports;
  }

  async request(path, shape, { method = 'GET', body, status = 200, service = 'frontend' } = {}) {
    const started = performance.now();
    const res = await fetch(this.origin[service] + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(7000), redirect: 'error',
    });
    const value = await res.json();
    this.run.http.push({ group: this.group, service, method, path, status: res.status,
      ms: roundMs(performance.now() - started), shape, ...(body === undefined ? {} : { request: body }), body: value });
    assert.equal(res.status, status, method + ' ' + path + ' ' + JSON.stringify(value).slice(0, 150));
    assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
    return value;
  }

  board() { return this.request('/api/prs/42', 'Board'); }
  handoff() { return this.request('/api/prs/42/handoff', 'Handoff'); }

  async smoke(withoutAi) {
    await this.prepare();
    const args = ['ops/run_demo.py', '--smoke'];
    if (withoutAi) args.push('--without-ai');
    const child = launch(this.run.python, args, { cwd: this.run.source, env: this.env });
    try {
      const code = await within(child.closed, 30000, '데모 런처 시간 초과');
      assert.equal(code, 0, child.output());
      const boardLine = child.output().split(/\r?\n/).find(line => line.startsWith(this.origin.frontend + '/'));
      assert.ok(boardLine?.includes('PR 42 · on_hold · ' + (withoutAi ? '요약 미제공' : '데모 요약')), child.output());
      return { args, code, boardLine, closedPorts: await assertPortsClosed(this.ports) };
    } finally { await stopTree(child); }
  }
}
