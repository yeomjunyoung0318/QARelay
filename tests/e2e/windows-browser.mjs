import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { launch, stopTree, within } from './local-product.mjs';

const waitMs = 7000;

class Page {
  constructor(socket) {
    this.socket = socket;
    this.serial = 0;
    this.pending = new Map();
    this.events = new EventEmitter();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method) this.events.emit(message.method, message.params);
      const callback = this.pending.get(message.id);
      if (callback) {
        this.pending.delete(message.id);
        if (message.error) callback.reject(new Error(message.error.message));
        else callback.resolve(message.result);
      }
    });
    socket.addEventListener('close', () => {
      for (const callback of this.pending.values()) callback.reject(new Error('브라우저 연결 종료'));
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await within(new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('브라우저 탭 연결 실패')), { once: true });
    }), waitMs, '탭 연결 시간 초과');
    return new Page(socket);
  }

  async send(method, params = {}) {
    const id = ++this.serial;
    try {
      return await within(new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.socket.send(JSON.stringify({ id, method, params }));
      }), waitMs, method + ' 시간 초과');
    } finally { this.pending.delete(id); }
  }

  async evaluate(fn, ...args) {
    const params = args.map(value => JSON.stringify(value)).join(',');
    const result = await this.send('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')(' + params + ')', returnByValue: true, awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  async waitFor(predicate, ...args) {
    for (const end = performance.now() + waitMs; performance.now() < end;) {
      try {
        const value = await this.evaluate(predicate, ...args);
        if (value) return value;
      } catch (error) {
        if (!/context was destroyed|Cannot find context/i.test(error.message)) throw error;
      }
      await pause(20);
    }
    throw new Error('DOM 대기 시간 초과 ' + predicate.toString() + ' ' + JSON.stringify(args));
  }

  async key(key) {
    const keyCode = { Tab: 9, Enter: 13, Escape: 27, Space: 32 }[key];
    const value = key === 'Space' ? ' ' : key;
    const down = key === 'Space' ? 'keyDown' : 'rawKeyDown';
    for (const type of [down, 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key: value, code: key, windowsVirtualKeyCode: keyCode });
    }
  }

  async tabTo(selector) {
    for (let count = 0; count <= 40; count++) {
      if (await this.evaluate(s => document.activeElement.matches(s), selector)) return count;
      await this.key('Tab');
    }
    throw new Error('Tab으로 도달할 수 없음 ' + selector);
  }

  async click(selector) {
    const point = await this.evaluate(s => {
      const control = document.querySelector(s);
      control.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      // 여러 줄에 걸친 원본 ID의 전체 경계 중앙은 글자가 없는 여백일 수 있다.
      for (const rect of control.getClientRects()) {
        const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
        const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
        if (right <= left || bottom <= top) continue;
        const x = (left + right) / 2, y = (top + bottom) / 2;
        if (control.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      throw new Error('클릭 위치에 컨트롤이 없습니다. ' + s);
    }, selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point });
    }
  }

  viewport(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async capture(output, fullPage = false) {
    const params = { format: 'png' };
    if (fullPage) {
      const { cssContentSize } = await this.send('Page.getLayoutMetrics');
      const width = Math.max(cssContentSize.width, await this.evaluate(() => innerWidth));
      params.clip = { ...cssContentSize, width, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const { data } = await this.send('Page.captureScreenshot', params);
    await writeFile(output, Buffer.from(data, 'base64'));
  }
}

export class WindowsBrowser {
  constructor(stack) { this.stack = stack; }

  async open() {
    const chrome = join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
    const edge = join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe');
    const executable = [chrome, edge].find(existsSync);
    assert.ok(executable, '설치된 Windows Chrome 또는 Edge가 필요합니다.');
    const profile = join(this.stack.dir, 'browser-profile');
    // Windows에서 브라우저가 다른 토큰의 프로세스로 재실행되어 PID와 임시 프로필을 잃는 일을 막는다.
    this.child = launch(executable, ['--headless=new', '--do-not-de-elevate', '--no-first-run', '--no-default-browser-check',
      '--disable-sync', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
      '--disable-default-apps', '--disable-breakpad', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
      'about:blank'], { cwd: this.stack.dir });
    let port;
    for (const end = performance.now() + 10000; performance.now() < end && !port;) {
      try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch (error) {
        // Windows의 디버깅 포트 파일은 쓰는 동안 공유 잠금이 걸릴 수 있다.
        if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error;
      }
      if (this.child.processHandle.exitCode !== null) break;
      if (!port) await pause(50);
    }
    assert.ok(port, '격리 브라우저 기동 실패 ' + this.child.output());
    this.debug = 'http://127.0.0.1:' + port;
    const targets = await this.targets('/json/list');
    this.page = await Page.connect(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
    await this.page.send('Page.enable');
    const version = await this.page.send('Browser.getVersion');
    const platform = await this.page.evaluate(() => navigator.platform);
    assert.equal(platform, 'Win32');
    await this.page.viewport(1440, 1000);
    return { browser: version.product, platform, userAgent: version.userAgent, viewport: [1440, 1000] };
  }

  async targets(path, method = 'GET') {
    const res = await fetch(this.debug + path, { method, signal: AbortSignal.timeout(waitMs) });
    assert.equal(res.status, 200);
    return res.json();
  }

  async newBlankPage() {
    const target = await this.targets('/json/new?about:blank', 'PUT');
    return Page.connect(target.webSocketDebuggerUrl);
  }

  async observeDownloads(directory) {
    const target = await this.targets('/json/version');
    const observer = await Page.connect(target.webSocketDebuggerUrl);
    try {
      await observer.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory, eventsEnabled: true });
      return observer;
    } catch (error) {
      observer.socket.close();
      throw error;
    }
  }

  async close() {
    if (!this.child) return;
    try {
      if (this.page) {
        await this.page.send('Browser.close');
        await within(this.child.closed, 5000, '브라우저 정상 종료 시간 초과');
      }
    } finally {
      this.page?.socket.close();
      await stopTree(this.child);
      this.child = undefined;
    }
  }
}
