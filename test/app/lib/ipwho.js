import { createIpwho } from '@ipwho/nextjs';

export const ipwho = createIpwho({
  trustedProxies: 1,
  timeoutMs: 500,
  skip: (request) => request.nextUrl.pathname === '/health',
  // The stand-in API of scripts/test-app.mjs. Never the real one.
  fetch: (url, init) => fetch(url.replace('https://api.ipwho.org', process.env.FAKE_API), init),
});
