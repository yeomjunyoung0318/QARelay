export function readSettings(environment) {
  const rawPort = environment.QA_FRONTEND_PORT ?? '4173';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('QA_FRONTEND_PORT에 1–65535의 정수를 지정하세요.');
  }

  let backend;
  try {
    backend = new URL(environment.QA_BACKEND_URL ?? 'http://127.0.0.1:4310');
  } catch {
    throw new Error('QA_BACKEND_URL에 백엔드의 HTTP(S) 출처를 지정하세요.');
  }
  if (!['http:', 'https:'].includes(backend.protocol) || backend.username || backend.password ||
      backend.pathname !== '/' || backend.search || backend.hash) {
    throw new Error('QA_BACKEND_URL에는 스킴, 호스트, 포트만 지정하세요.');
  }
  return { port, backendOrigin: backend.origin };
}
