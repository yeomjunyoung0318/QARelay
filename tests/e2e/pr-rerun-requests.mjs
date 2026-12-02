import { roundMs, within } from './local-product.mjs';

// 프론트는 오류 본문을 읽지 않는다. 사용자가 받는 응답을 Chrome의 헤더 수신 시점에 읽고 그대로 진행한다.
export async function observeRerunPosts(page, origin) {
  const started = performance.now();
  const requests = new Map();
  const elapsed = () => roundMs(performance.now() - started);
  const contentType = headers => Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? null;
  const onRequest = ({ requestId, request }) => {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.origin !== origin || !/^\/api\/demo\/prs\/[^/]+\/rerun$/.test(url.pathname)) return;
    const data = { method: request.method, address: url.href, contentType: contentType(request.headers),
      body: request.postData ?? null, atMs: elapsed() };
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    requests.set(requestId, { data, done, finish });
  };
  const onPaused = async ({ requestId, networkId, responseStatusCode, responseHeaders, responseErrorReason }) => {
    const entry = requests.get(networkId);
    try {
      if (!entry) return;
      if (responseErrorReason) throw new Error(responseErrorReason);
      entry.data.status = responseStatusCode;
      entry.data.responseType = responseHeaders.find(header => header.name.toLowerCase() === 'content-type')?.value ?? null;
      const { body, base64Encoded } = await page.send('Fetch.getResponseBody', { requestId });
      entry.data.response = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
    } catch (error) {
      if (entry) entry.data.readError = error.message;
    } finally {
      try { await page.send('Fetch.continueRequest', { requestId }); }
      catch (error) { if (entry) entry.data.continueError = error.message; }
      if (entry) { entry.data.endedAtMs = elapsed(); entry.finish(); }
    }
  };
  const onFailed = ({ requestId, errorText }) => {
    const entry = requests.get(requestId);
    if (entry) { entry.data.networkError = errorText; entry.finish(); }
  };
  const listeners = [['Network.requestWillBeSent', onRequest], ['Fetch.requestPaused', onPaused],
    ['Network.loadingFailed', onFailed]];
  await page.send('Network.enable', { maxPostDataSize: 4096 });
  for (const [name, callback] of listeners) page.events.on(name, callback);
  await page.send('Fetch.enable', { patterns: [{ urlPattern: origin + '/api/demo/prs/*/rerun*', requestStage: 'Response' }] });
  return {
    async read() {
      const entries = [...requests.values()];
      try {
        await within(Promise.all(entries.map(entry => entry.done)), 7000, 'Chrome 재실행 POST 응답 수집 시간 초과');
      } catch (error) {
        for (const entry of entries) if (!entry.data.response && !entry.data.networkError) entry.data.readError ??= error.message;
      }
      return entries.map(entry => structuredClone(entry.data));
    },
    elapsed,
    async close() {
      try { await page.send('Fetch.disable'); }
      finally { for (const [name, callback] of listeners) page.events.off(name, callback); }
    },
  };
}
