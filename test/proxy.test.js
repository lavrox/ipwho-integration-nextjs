// The proxy and lookup() on real NextRequest objects, with a stand-in for the
// API. No key, no network. A built Next.js app is tested by scripts/test-app.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest, NextResponse } from 'next/server.js';
import { createIpwho, blockCountries, allowCountries } from '@ipwho/nextjs';
import { VERSION } from '../lookup.js';

// A reply captured from GET /ip/91.0.0.1?get=geoLocation,timezone,currency,security
const GERMANY = JSON.parse(readFileSync(new URL('./reply-91.0.0.1.json', import.meta.url), 'utf8'));

const json = (status, body) => new Response(JSON.stringify(body), { status });
const quiet = () => {};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function fakeApi(reply = () => json(200, GERMANY)) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return reply(url, init, calls.length);
  };
  return { calls, fetch };
}

/** An app set up with a stand-in API: `get(ip, path)` runs one request through the proxy. */
function app(options = {}, proxyOptions = {}, api = fakeApi()) {
  const ipwho = createIpwho({ apiKey: 'test-key', trustedProxies: 1, fetch: api.fetch, onError: quiet, ...options });
  const proxy = ipwho.proxy(proxyOptions);
  const run = (ip, path = '/', init = {}) =>
    proxy(new NextRequest(`https://example.com${path}`, {
      ...init,
      headers: { ...(ip ? { 'x-forwarded-for': ip } : {}), ...init.headers },
    }));
  // What server code behind the proxy would read.
  const get = async (ip, path) => {
    const response = await run(ip, path);
    const passed = response.headers.get('x-middleware-request-x-ipwho-result');
    assert.ok(passed, `the request was not passed on (status ${response.status})`);
    return ipwho.lookup(new Headers({ 'x-ipwho-result': passed }));
  };
  return { api, ipwho, proxy, run, get, status: async (ip, path) => (await run(ip, path)).status };
}

test('gives country, currency, time zone and VPN/Tor flags', async () => {
  const body = await app().get('91.0.0.1');
  assert.equal(body.ip, '91.0.0.1');
  assert.equal(body.countryCode, 'DE');
  assert.equal(body.country, 'Germany');
  assert.equal(body.isEU, true);
  assert.equal(body.currency, 'EUR');
  assert.equal(body.timezone, 'Europe/Berlin');
  assert.equal(body.isVpn, false);
  assert.equal(body.isTor, false);
  assert.equal(body.error, null);
  assert.equal(body.data.geoLocation.postal_Code, '40211'); // the API's own key names
  assert.equal('current_time' in body.data.timezone, false);
  assert.ok(Object.isFrozen(body.data.geoLocation));
});

test('an address with no known country gives nulls, not "in the EU"', async () => {
  // The shape returned for 2606:4700:4700::1111 on 29 December 2026.
  const api = fakeApi(() =>
    json(200, { success: true, data: { currency: null, geoLocation: { countryCode: null, country: null, is_in_eu: true } } }),
  );
  const body = await app({}, {}, api).get('2606:4700:4700::1111');
  assert.equal(body.countryCode, null);
  assert.equal(body.isEU, null);
  assert.equal(body.currency, null);
  assert.equal(body.timezone, null);
  assert.equal(body.isVpn, null);
  assert.equal(body.error, null);
});

test('names with non-English letters reach server code unchanged', async () => {
  const reply = structuredClone(GERMANY);
  reply.data.geoLocation.city = 'Düsseldorf – 東京';
  const body = await app({}, {}, fakeApi(() => json(200, reply))).get('91.0.0.1');
  assert.equal(body.data.geoLocation.city, 'Düsseldorf – 東京');
});

test('sends the key in a header only, and refuses redirects', async () => {
  const { api, get } = app();
  await get('91.0.0.1');
  const [{ url, init }] = api.calls;
  assert.equal(url, 'https://api.ipwho.org/ip/91.0.0.1?get=geoLocation,timezone,currency,security');
  assert.equal(init.headers['X-API-Key'], 'test-key');
  assert.equal(init.headers['User-Agent'], `ipwho-nextjs/${VERSION}`);
  assert.equal(init.redirect, 'manual');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);
});

test('the User-Agent version is the package version', () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});

test('the key is not in anything passed to server code', async () => {
  const { run } = app({ apiKey: 'secret-key-123' });
  const response = await run('91.0.0.1');
  assert.doesNotMatch(JSON.stringify([...response.headers]), /secret-key-123/);
});

test('one lookup for repeat and simultaneous requests from one address', async () => {
  const api = fakeApi(async () => {
    await wait(30);
    return json(200, GERMANY);
  });
  const { get, ipwho } = app({}, {}, api);
  await Promise.all([get('91.0.0.1'), get('91.0.0.1'), get('91.0.0.1')]);
  await get('91.0.0.1');
  await ipwho.lookup(new Headers({ 'x-forwarded-for': '91.0.0.1' }));
  assert.equal(api.calls.length, 1);
});

test('looks an address up again when the cache time is over', async () => {
  const { api, get } = app({ cacheTtlMs: 1 });
  await get('91.0.0.1');
  await wait(10);
  await get('91.0.0.1');
  assert.equal(api.calls.length, 2);
});

test('keeps at most maxEntries addresses', async () => {
  const { api, get } = app({ maxEntries: 1 });
  await get('91.0.0.1');
  await get('91.0.0.2');
  await get('91.0.0.1');
  assert.equal(api.calls.length, 3);
});

test('private and local addresses are not sent to the API', async () => {
  const { api, get } = app();
  for (const ip of [undefined, '10.0.0.1', '100.64.0.1', '169.254.1.1', '172.31.0.1', '192.168.1.5', '224.0.0.1',
    '255.255.255.255', '::', '::1', 'fd00::1', 'fe80::1%eth0', 'ff02::1', '::ffff:127.0.0.1', '::FFFF:a00:1',
    '0:0:0:0:0:ffff:c0a8:0101', 'garbage', '1.2.3', '091.0.0.1', '91.0.0.1/24', '1::2::3']) {
    assert.equal((await get(ip)).error, 'no_public_ip', String(ip));
  }
  assert.equal(api.calls.length, 0);
});

test('cleans ports and IPv4-mapped forms, and handles IPv6', async () => {
  const { get } = app();
  assert.equal((await get('91.0.0.1:5555')).ip, '91.0.0.1');
  assert.equal((await get('::ffff:91.0.0.2')).ip, '91.0.0.2');
  assert.equal((await get('0:0:0:0:0:FFFF:91.0.0.3')).ip, '91.0.0.3');
  assert.equal((await get('::ffff:5b00:4')).ip, '91.0.0.4');
  assert.equal((await get('[2a02:8100::1]:443')).ip, '2a02:8100::1');
  assert.equal((await get('172.32.0.1')).ip, '172.32.0.1');
});

test('IPv6 addresses in one /64 share a lookup, each keeping its own ip', async () => {
  const { api, get } = app();
  assert.equal((await get('2a02:8100:1:2::1')).ip, '2a02:8100:1:2::1');
  const second = await get('2a02:8100:0001:0002:ffff:ffff:ffff:ffff');
  assert.equal(second.ip, '2a02:8100:0001:0002:ffff:ffff:ffff:ffff');
  assert.equal(second.countryCode, 'DE');
  assert.equal(api.calls.length, 1);
  await get('2a02:8100:1:3::1');
  await get('2a02:8100::1');
  assert.equal(api.calls.length, 3);
});

test('reserved and documentation addresses are not sent', async () => {
  const { api, get } = app();
  for (const ip of ['192.0.0.1', '192.0.2.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '2001:db8::1', '64:ff9b::5b00:1']) {
    assert.equal((await get(ip)).error, 'no_public_ip', ip);
  }
  assert.equal(api.calls.length, 0);
});

test('X-Forwarded-For is not trusted by default', async () => {
  const { api, get } = app({ trustedProxies: 0 });
  assert.equal((await get('91.0.0.1')).error, 'no_public_ip');
  assert.equal(api.calls.length, 0);
});

test('trustedProxies counts from the right, so a visitor cannot pick their address', async () => {
  const one = app();
  assert.equal((await one.get('8.8.4.4, 91.0.0.1')).ip, '91.0.0.1');
  const two = app({ trustedProxies: 2 });
  assert.equal((await two.get('8.8.4.4, 91.0.0.2, 10.0.0.1')).ip, '91.0.0.2');
  assert.equal((await two.get('91.0.0.1')).error, 'no_public_ip'); // fewer entries than proxies
});

test('getIp replaces the header count, and may be async', async () => {
  const { get } = app({ getIp: async (headers) => headers.get('x-forwarded-for') && '91.0.0.9' });
  assert.equal((await get('8.8.4.4')).ip, '91.0.0.9');
});

test('skip makes no lookup, and may be async', async () => {
  const { api, get } = app({ skip: async (request) => request.nextUrl.pathname === '/health' });
  assert.equal((await get('91.0.0.1', '/health')).error, 'skipped');
  assert.equal(api.calls.length, 0);
});

test('failures never fail the request, and say why', async () => {
  const cases = [
    ['not_found', () => json(404, { success: false, message: 'Reserved range/Invalid IP address' })],
    ['invalid_api_key', () => json(401, { error: 'invalid_api_key' })],
    ['missing_entitlement', () => json(403, { error: 'missing_entitlement' })],
    ['rate_limit_exceeded', () => json(429, { error: 'rate_limit_exceeded' })],
    ['runtime_unavailable', () => json(503, { error: 'runtime_unavailable' })],
    ['http_500', () => json(500, { success: false, message: 'lookup error' })],
    ['http_404', () => new Response('<html>not found</html>', { status: 404 })],
    ['http_302', () => new Response(null, { status: 302, headers: { location: 'https://example.com' } })],
    ['bad_response', () => new Response('<html>', { status: 200 })],
    ['network_error', () => Promise.reject(new TypeError('fetch failed'))],
  ];
  for (const [code, reply] of cases) {
    const body = await app({}, {}, fakeApi(reply)).get('91.0.0.1');
    assert.equal(body.error, code);
    assert.equal(body.countryCode, null, code);
    assert.equal(body.data, null, code);
  }
});

test('a slow API is given up on after timeoutMs, even if fetch ignores the signal', async () => {
  const api = fakeApi(() => new Promise(() => {}));
  assert.equal((await app({ timeoutMs: 20 }, {}, api).get('91.0.0.1')).error, 'timeout');
  assert.equal(api.calls[0].init.signal.aborted, true);
});

test('after a refusal it stops calling for a while', async () => {
  for (const status of [401, 403, 429]) {
    const { api, get } = app({}, {}, fakeApi(() => json(status, { error: 'rate_limit_exceeded' })));
    await get('91.0.0.1');
    assert.equal((await get('91.0.0.2')).error, 'rate_limit_exceeded');
    assert.equal(api.calls.length, 1, String(status));
  }
});

test('after a burst limit it calls again about a second later', async () => {
  const api = fakeApi((url, init, n) => (n === 1 ? json(429, { error: 'burst_limit_exceeded' }) : json(200, GERMANY)));
  const { get } = app({}, {}, api);
  await get('91.0.0.1');
  await wait(1100);
  assert.equal((await get('91.0.0.1')).countryCode, 'DE');
});

test('a known country is kept when a later lookup fails or is refused', async () => {
  for (const status of [500, 429]) {
    const api = fakeApi((url, init, n) => (n === 1 ? json(200, GERMANY) : json(status, { error: 'rate_limit_exceeded' })));
    const { status: run } = app({ cacheTtlMs: 1 }, { rules: [blockCountries(['DE'])] }, api);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(await run('91.0.0.1'), 403, `${status}, request ${i + 1}`);
      await wait(10);
    }
  }
});

test('a late burst reply does not shorten a longer pause', async () => {
  const api = fakeApi(async (url, init, n) => {
    await wait(n === 1 ? 20 : 60);
    return json(429, { error: n === 1 ? 'rate_limit_exceeded' : 'burst_limit_exceeded' });
  });
  const { get } = app({}, {}, api);
  await Promise.all([get('91.0.0.1'), get('91.0.0.2')]);
  assert.equal(api.calls.length, 2);
  await wait(1100);
  assert.equal((await get('91.0.0.3')).error, 'rate_limit_exceeded');
  assert.equal(api.calls.length, 2);
});

test('an async onError that rejects does not crash or fail the request', async () => {
  const onError = async () => {
    throw new Error('logger down');
  };
  assert.equal((await app({ onError }, {}, fakeApi(() => json(500, {}))).get('91.0.0.1')).error, 'http_500');
  await wait(20); // an unhandled rejection would fail this test
});

test('a signed result is accepted for about a minute only', async (t) => {
  const { ipwho, run } = app();
  const signed = (await run('91.0.0.1')).headers.get('x-middleware-request-x-ipwho-result');
  const headers = new Headers({ 'x-ipwho-result': signed });
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 50_000);
  assert.equal((await ipwho.lookup(headers)).countryCode, 'DE');
  for (const offset of [70_000, -70_000]) {
    clock.mock.mockImplementation(() => now + offset);
    // No forwarded address here, so nothing but the header could give a country.
    assert.equal((await ipwho.lookup(headers)).error, 'no_public_ip', String(offset));
  }
});

test('a rule covers the addresses the page parts are served from', async () => {
  const { status } = app({}, { rules: [blockCountries(['DE'], { path: '/shop' })] });
  for (const path of ['/shop.rsc', '/shop.segments/_tree.segment.rsc', '/shop.segments/shop/__PAGE__.segment.rsc',
    '/shop.segments/shop/__PAGE__.segment', '/SHOP.segments/shop/__PAGE__.segment.rsc', '/shop/a.rsc']) {
    assert.equal(await status('91.0.0.1', path), 403, path);
  }
  for (const path of ['/shopping.rsc', '/other.segments/shop/__PAGE__.segment.rsc']) {
    assert.equal(await status('91.0.0.1', path), 200, path);
  }
});

test('errors reported to onError never contain the key', async () => {
  const seen = [];
  const api = fakeApi(() => Promise.reject(new TypeError('bad header: secret-key-123')));
  await app({ apiKey: 'secret-key-123', onError: (e) => seen.push(e) }, {}, api).get('91.0.0.1');
  assert.equal(seen.length, 1);
  assert.doesNotMatch(`${seen[0].message} ${seen[0].stack} ${JSON.stringify(seen[0])}`, /secret-key-123/);
});

test('a throwing onError does not fail the request', async () => {
  const onError = () => {
    throw new Error('logger down');
  };
  assert.equal((await app({ onError }, {}, fakeApi(() => json(500, {}))).get('91.0.0.1')).error, 'http_500');
});

test('warns once when a forwarded request has no public address', async () => {
  const seen = [];
  const { get } = app({ onError: (e) => seen.push(e.message) });
  // Local development: Next.js adds the loopback address itself.
  for (const ip of [undefined, '::1', '127.0.0.1', '::ffff:127.0.0.1']) await get(ip);
  assert.equal(seen.length, 0);
  await get('10.0.0.1');
  await get('10.0.0.2');
  assert.equal(seen.length, 1);
  assert.match(seen[0], /trustedProxies/);
});

test('blockCountries refuses a listed country and lets others through', async () => {
  const rules = [
    blockCountries(['de'], { path: '/blocked' }),
    blockCountries(['DE'], { path: ['/legal', '/terms'], status: 451 }),
    blockCountries(['FR'], { path: '/other' }),
  ];
  const { run, status } = app({}, { rules });
  const blocked = await run('91.0.0.1', '/blocked');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get('cache-control'), 'private, no-store');
  assert.equal(await blocked.text(), 'Sorry, this is not available in your country.');
  assert.equal(await status('91.0.0.1', '/legal'), 451);
  assert.equal(await status('91.0.0.1', '/terms/a'), 451);
  assert.equal(await status('91.0.0.1', '/other'), 200);
  assert.equal(await status('91.0.0.1', '/'), 200);
});

test('a rule covers its path and what is under it, however it is spelled', async () => {
  const { status } = app({}, { rules: [blockCountries(['DE'], { path: '/Shop/' })] });
  for (const path of ['/shop', '/shop/', '/shop/a/b', '/SHOP', '/%73hop', '//shop', '/a/../shop', '/shop%2Fa', '/shop?x=1']) {
    assert.equal(await status('91.0.0.1', path), 403, path);
  }
  for (const path of ['/shopping', '/a/shop', '/', '/%E0%A4%A']) assert.equal(await status('91.0.0.1', path), 200, path);
});

test('rule paths are given without the basePath', async () => {
  const { proxy } = app({}, { rules: [blockCountries(['DE'], { path: '/shop' })] });
  const request = new NextRequest('https://example.com/base/shop', {
    headers: { 'x-forwarded-for': '91.0.0.1' },
    nextConfig: { basePath: '/base' },
  });
  assert.equal((await proxy(request)).status, 403);
});

test('onBlock sends its own response, marked private', async () => {
  const redirect = blockCountries(['DE'], {
    path: '/a',
    onBlock: (request, info) => NextResponse.redirect(new URL(`/sorry?from=${info.countryCode}`, request.url)),
  });
  const rewrite = blockCountries(['DE'], {
    path: '/b',
    onBlock: async (request) => NextResponse.rewrite(new URL('/sorry', request.url)),
  });
  const plain = blockCountries(['DE'], { path: '/c', onBlock: (request) => Response.redirect(new URL('/sorry', request.url)) });
  const { run } = app({}, { rules: [redirect, rewrite, plain] });
  const a = await run('91.0.0.1', '/a');
  assert.equal(a.status, 307);
  assert.equal(a.headers.get('location'), 'https://example.com/sorry?from=DE');
  assert.equal(a.headers.get('cache-control'), 'private, no-store');
  const b = await run('91.0.0.1', '/b');
  assert.equal(b.headers.get('x-middleware-rewrite'), 'https://example.com/sorry');
  assert.equal(b.headers.get('cache-control'), 'private, no-store');
  const c = await run('91.0.0.1', '/c');
  assert.equal(c.status, 302);
  assert.equal(c.headers.get('cache-control'), 'private, no-store');
});

test('onBlock that returns nothing is an error, not a silent pass', async () => {
  const { run } = app({}, { rules: [blockCountries(['DE'], { onBlock: () => undefined })] });
  await assert.rejects(run('91.0.0.1'), /must return a response/);
});

test('allowCountries lets through only the listed countries', async () => {
  const rules = [allowCountries(['DE', 'FR'], { path: '/eu' }), allowCountries(['AU'], { path: '/au' })];
  const { status } = app({}, { rules });
  assert.equal(await status('91.0.0.1', '/eu'), 200);
  assert.equal(await status('91.0.0.1', '/au'), 403);
});

test('an unknown country is let through, unless unknown is "block"', async () => {
  const rules = [
    allowCountries(['AU'], { path: '/lenient' }),
    blockCountries(['DE'], { path: '/lenient' }),
    blockCountries(['DE'], { path: '/strict', unknown: 'block' }),
  ];
  const { status } = app({}, { rules }, fakeApi(() => json(500, {})));
  assert.equal(await status('91.0.0.1', '/lenient'), 200);
  assert.equal(await status('91.0.0.1', '/strict'), 403);
});

test('a skipped request counts as an unknown country', async () => {
  const { status } = app({ skip: () => true }, { rules: [blockCountries(['DE'], { unknown: 'block' })] });
  assert.equal(await status('91.0.0.1'), 403);
});

test('onAllow sees the information and can answer or rewrite', async () => {
  const { run } = app({}, {
    onAllow: (request, info, requestHeaders) => {
      if (request.nextUrl.pathname === '/prices') {
        return NextResponse.rewrite(new URL(`/prices/${info.currency}`, request.url), { request: { headers: requestHeaders } });
      }
      return undefined;
    },
  });
  const response = await run('91.0.0.1', '/prices');
  assert.equal(response.headers.get('x-middleware-rewrite'), 'https://example.com/prices/EUR');
  assert.ok(response.headers.get('x-middleware-request-x-ipwho-result'));
  assert.equal((await run('91.0.0.1', '/')).headers.get('x-middleware-next'), '1');
});

test('lookup() works without the proxy, from Headers or Pages Router headers', async () => {
  const { api, ipwho } = app();
  assert.equal((await ipwho.lookup(new Headers({ 'x-forwarded-for': '91.0.0.1' }))).countryCode, 'DE');
  assert.equal((await ipwho.lookup({ 'x-forwarded-for': '91.0.0.1', ':path': '/', cookie: undefined })).countryCode, 'DE');
  assert.equal(api.calls.length, 1);
  await assert.rejects(ipwho.lookup(), /lookup\(await headers\(\)\)/);
  await assert.rejects(ipwho.lookup({ headers: {} }), /lookup\(await headers\(\)\)/);
});

test('a result header the app did not sign is ignored', async () => {
  const { api, ipwho, run } = app();
  const forged = `${'0'.repeat(64)}.${encodeURIComponent(JSON.stringify({ countryCode: 'AU' }))}`;
  for (const value of [forged, '{"countryCode":"AU"}', 'x']) {
    const headers = new Headers({ 'x-ipwho-result': value, 'x-forwarded-for': '91.0.0.1' });
    assert.equal((await ipwho.lookup(headers)).countryCode, 'DE', value);
  }
  // Signed with another key.
  const other = await app({ apiKey: 'other-key' }).run('91.0.0.5');
  const headers = new Headers({ 'x-ipwho-result': other.headers.get('x-middleware-request-x-ipwho-result') });
  assert.equal((await ipwho.lookup(headers)).error, 'no_public_ip');
  // The proxy writes over whatever the visitor sent.
  const response = await run('91.0.0.1', '/', { headers: { 'x-ipwho-result': forged } });
  assert.notEqual(response.headers.get('x-middleware-request-x-ipwho-result'), forged);
  assert.equal(api.calls.length, 1);
});

test('the key is read from IPWHO_API_KEY on first use, and its absence stops the request', async () => {
  const previous = process.env.IPWHO_API_KEY;
  delete process.env.IPWHO_API_KEY;
  try {
    const api = fakeApi();
    // Loading a file that sets this up must work without a key, as in `next build`.
    const ipwho = createIpwho({ fetch: api.fetch, trustedProxies: 1 });
    const proxy = ipwho.proxy({ rules: [blockCountries(['DE'])] });
    const request = new NextRequest('https://example.com/', { headers: { 'x-forwarded-for': '91.0.0.1' } });
    await assert.rejects(proxy(request), /IPWHO_API_KEY/);
    await assert.rejects(ipwho.lookup(request.headers), /IPWHO_API_KEY/);
    await assert.rejects(createIpwho({ apiKey: '  ' }).proxy()(request), /IPWHO_API_KEY/);
    process.env.IPWHO_API_KEY = ' from-env ';
    assert.equal((await proxy(request)).status, 403);
    assert.equal(api.calls[0].init.headers['X-API-Key'], 'from-env');
  } finally {
    if (previous === undefined) delete process.env.IPWHO_API_KEY;
    else process.env.IPWHO_API_KEY = previous;
  }
});

test('setup mistakes fail at start', () => {
  const { ipwho } = app();
  assert.throws(() => blockCountries('DE'), /array/);
  assert.throws(() => blockCountries(['Germany']), /two-letter/);
  assert.throws(() => blockCountries(['UK']), /GB/);
  assert.throws(() => blockCountries(['EU']), /not a country/);
  assert.throws(() => allowCountries([]), /empty/);
  assert.throws(() => blockCountries(['DE'], { unknown: 'deny' }), /unknown/);
  for (const status of ['403', 200, 600]) assert.throws(() => blockCountries(['DE'], { status }), /status/);
  assert.throws(() => blockCountries(['DE'], { onBlock: '/sorry' }), /onBlock/);
  for (const path of ['shop', '/shop/:path*', '/(.*)', '/[locale]/shop', '/shop?a', [], ['/a', 5]]) {
    assert.throws(() => blockCountries(['DE'], { path }), /path/, String(path));
  }
  assert.doesNotThrow(() => blockCountries(''.split(',')));
  assert.throws(() => ipwho.proxy({ rules: [['DE']] }), /rules/);
  assert.throws(() => ipwho.proxy({ rules: blockCountries(['DE']) }), /rules/);
  assert.throws(() => ipwho.proxy({ onAllow: true }), /onAllow/);
  for (const bad of [{ apiKey: 5 }, { timeoutMs: '1500' }, { timeoutMs: NaN }, { timeoutMs: 0 }, { cacheTtlMs: '50' },
    { maxEntries: NaN }, { maxEntries: 0 }, { trustedProxies: '1' }, { trustedProxies: -1 }, { trustedProxies: true },
    { getIp: 'x-real-ip' }, { skip: true }]) {
    assert.throws(() => createIpwho({ apiKey: 'k', ...bad }), TypeError, Object.keys(bad)[0]);
  }
});
