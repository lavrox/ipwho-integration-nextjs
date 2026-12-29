// Packs the package, installs it into a copy of test/app the way a user would,
// then builds and starts the app with Next.js and sends it real requests. The
// API is a stand-in on this machine: no key, no calls to ipwho.org.
//
//   npm run test:app                 Next.js 16
//   NEXT_MAJOR=15 npm run test:app   Next.js 15
//   VARIANTS=proxy npm run test:app  one build only
//   APP_TEST_DIR=/some/dir           where to build (default: the system temp folder)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const major = process.env.NEXT_MAJOR || '16';
const GERMANY = JSON.parse(readFileSync(join(root, 'test/reply-91.0.0.1.json'), 'utf8'));
const FRANCE = { success: true, data: { geoLocation: { countryCode: 'FR', country: 'France', is_in_eu: true } } };
const AUSTRALIA = {
  success: true,
  data: { geoLocation: { countryCode: 'AU', country: 'Australia', is_in_eu: false }, currency: { code: 'AUD' } },
};

// proxy.js is the Next.js 16 name; middleware.js is the older one, which runs in
// the Edge runtime unless it asks for Node.js.
const VARIANTS = {
  16: {
    proxy: { file: 'proxy.js', name: 'proxy', runtime: 'nodejs' },
    'base-path': { file: 'proxy.js', name: 'proxy', runtime: 'nodejs', base: '/base' },
    middleware: { file: 'middleware.js', name: 'middleware', runtime: 'edge' },
  },
  15: {
    middleware: { file: 'middleware.js', name: 'middleware', runtime: 'edge' },
    'base-path': { file: 'middleware.js', name: 'middleware', runtime: 'edge', base: '/base' },
    'middleware-node': { file: 'middleware.js', name: 'middleware', runtime: 'nodejs', config: "runtime: 'nodejs', " },
  },
}[major];

// --- stand-in API ---------------------------------------------------------
const calls = [];
const api = http.createServer((req, res) => {
  calls.push({ url: req.url, headers: req.headers });
  const ip = decodeURIComponent(req.url.split('?')[0].slice('/ip/'.length));
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (ip === '91.0.0.1') return send(200, GERMANY);
  if (ip === '91.0.0.2') return send(200, AUSTRALIA);
  if (ip === '91.0.0.4') return undefined; // never answers
  if (ip === '91.0.0.5') return send(200, FRANCE);
  return send(500, { success: false, message: 'lookup error' });
});

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

/** A request with full control of the path and headers (fetch would tidy them). */
function request(port, path, headers = {}) {
  return new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', fail);
    req.end();
  });
}

async function startApp(dir, env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: dir,
    env: { ...process.env, ...env },
    detached: true, // its own process group, so all of it can be stopped
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((done) => child.once('exit', done));
    process.kill(-child.pid, 'SIGTERM');
    await gone;
  };
  for (let i = 0; i < 100; i += 1) {
    try {
      await request(port, '/favicon.ico');
      return { port, stop, output: () => output };
    } catch {
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  await stop();
  throw new Error(`the app did not start:\n${output}`);
}

// --- the checks -----------------------------------------------------------
async function check(dir, variant, fakeApi) {
  calls.length = 0;
  const app = await startApp(dir, { FAKE_API: fakeApi, IPWHO_API_KEY: 'test-key-123', TEST_BASE_PATH: variant.base ?? '' });
  const base = variant.base ?? '';
  // Every address below is inside the app's basePath; '/' is the basePath itself.
  const at = (path) => (base && path === '/' ? base : `${base}${path}`);
  const get = (path, ip, extra = {}) => request(app.port, at(path), { ...(ip ? { 'X-Forwarded-For': ip } : {}), ...extra });
  const who = async (path, ip, extra) => {
    const res = await get(path, ip, extra);
    assert.equal(res.status, 200, `${path} ${ip}`);
    return JSON.parse(res.body);
  };
  try {
    // The route handler reads the answer the proxy got: one call for both.
    const res = await get('/api/whoami', '91.0.0.1');
    assert.equal(res.status, 200, res.body);
    assert.equal(res.headers['x-test-runtime'], variant.runtime);
    const germany = JSON.parse(res.body);
    assert.equal(germany.ip, '91.0.0.1');
    assert.equal(germany.countryCode, 'DE');
    assert.equal(germany.currency, 'EUR');
    assert.equal(germany.timezone, 'Europe/Berlin');
    assert.equal(germany.error, null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/ip/91.0.0.1?get=geoLocation,timezone,currency,security');
    assert.equal(calls[0].headers['x-api-key'], 'test-key-123');
    assert.match(calls[0].headers['user-agent'], /^ipwho-nextjs\/\d/);
    // A server component, the same way.
    assert.match((await get('/', '91.0.0.1')).body, /data-country="DE"/);
    assert.equal(calls.length, 1);

    // A rule with no path covers the home page and every other page.
    for (const path of ['/', '/shop', '/sorry']) {
      assert.equal((await get(path, '91.0.0.5')).status, 403, `${at(path)} with a rule for every path`);
    }
    assert.equal((await get('/', '91.0.0.2')).status, 200);

    // Country rules.
    const refused = await get('/shop', '91.0.0.1');
    assert.equal(refused.status, 403);
    assert.equal(refused.headers['cache-control'], 'private, no-store');
    assert.match((await get('/shop', '91.0.0.2')).body, /SHOP-CONTENT/);
    for (const [path, extra] of [
      ['/shop/'], ['/SHOP'], ['/%73hop'], ['//shop'], ['/shop?_rsc=1', { RSC: '1' }], ['/shop.rsc'],
      ['/shop', { RSC: '1', 'Next-Router-Prefetch': '1' }], ['/shop', { 'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware' }],
      // The addresses Next.js prefetches page parts from.
      ['/shop.segments/_tree.segment.rsc'], ['/shop.segments/shop/__PAGE__.segment.rsc'],
      ['/shop', { RSC: '1', 'Next-Router-Prefetch': '1', 'Next-Router-Segment-Prefetch': '/shop/__PAGE__' }],
    ]) {
      const other = await get(path, '91.0.0.1', extra);
      assert.doesNotMatch(other.body, /SHOP-CONTENT/, `${path} ${JSON.stringify(extra)} got through (${other.status})`);
    }
    assert.equal((await get('/legal', '91.0.0.1')).status, 451);
    assert.equal((await get('/members', '91.0.0.2')).status, 200);
    assert.equal((await get('/members', '91.0.0.1')).status, 403);
    assert.equal((await get('/members')).status, 403); // unknown: 'block'
    const elsewhere = await get('/elsewhere', '91.0.0.1');
    assert.match(elsewhere.body, /SORRY-CONTENT/);
    // /sorry is a dynamic page; a prerendered one would replace this header.
    assert.match(elsewhere.headers['cache-control'], /no-store/);

    // Pages Router, including the data address the browser uses.
    assert.equal((await get('/legacy', '91.0.0.1')).status, 403);
    assert.match((await get('/legacy', '91.0.0.2')).body, /data-country="AU"/);
    const buildId = readFileSync(join(dir, '.next/BUILD_ID'), 'utf8').trim();
    const dataPath = `/_next/data/${buildId}/legacy.json`;
    const dataRefused = await get(dataPath, '91.0.0.1', { 'x-nextjs-data': '1' });
    assert.doesNotMatch(dataRefused.body, /pageProps/, `the data address got through (${dataRefused.status})`);
    assert.match((await get(dataPath, '91.0.0.2', { 'x-nextjs-data': '1' })).body, /"countryCode":"AU"/);

    // A header made up by the visitor is ignored, with and without the proxy.
    const forged = { 'x-ipwho-result': `${'0'.repeat(64)}.${encodeURIComponent('{"countryCode":"AU"}')}` };
    assert.equal((await who('/api/whoami', '91.0.0.1', forged)).countryCode, 'DE');
    const open = await get('/api/open', '91.0.0.1', forged);
    assert.equal(open.headers['x-test-runtime'], undefined); // the matcher leaves it out
    assert.equal(JSON.parse(open.body).countryCode, 'DE');
    assert.equal((await get('/shop', '91.0.0.1', forged)).status, 403);

    // Addresses: the right-most entry, over one or two header lines.
    assert.equal((await who('/api/whoami', '91.0.0.2, 91.0.0.1')).ip, '91.0.0.1');
    assert.equal((await who('/api/whoami', ['91.0.0.2', '91.0.0.1'])).ip, '91.0.0.1');
    // With no header, Next.js fills in the connection's address: here loopback.
    assert.equal((await who('/api/whoami')).error, 'no_public_ip');

    // No answer never fails the request.
    assert.equal((await who('/api/whoami', '91.0.0.3')).error, 'http_500');
    assert.equal((await who('/api/whoami', '91.0.0.4')).error, 'timeout');
    const before = calls.length;
    assert.equal((await who('/health', '91.0.0.2')).error, 'skipped');
    assert.equal(calls.length, before);

    assert.doesNotMatch(app.output(), /test-key-123/);
  } catch (error) {
    console.error(app.output());
    throw error;
  } finally {
    await app.stop();
  }

  // Without a key nothing is let through.
  const keyless = await startApp(dir, { FAKE_API: fakeApi, IPWHO_API_KEY: '', TEST_BASE_PATH: variant.base ?? '' });
  try {
    const res = await request(keyless.port, `${variant.base ?? ''}/shop`, { 'X-Forwarded-For': '91.0.0.2' });
    assert.equal(res.status, 500);
    assert.doesNotMatch(res.body, /SHOP-CONTENT/);
    assert.match(keyless.output(), /set IPWHO_API_KEY/);
  } finally {
    await keyless.stop();
  }
}

// --- build and run --------------------------------------------------------
const work = mkdtempSync(join(process.env.APP_TEST_DIR || tmpdir(), 'ipwho-next-'));
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
delete env.IPWHO_API_KEY; // the build must work without the key
const run = (command, args, cwd) => execFileSync(command, args, { cwd, env, stdio: 'inherit' });

try {
  const tarball = execFileSync('npm', ['pack', '--silent', '--pack-destination', work], { cwd: root, encoding: 'utf8' }).trim();
  const dir = join(work, 'app');
  cpSync(join(root, 'test/app'), dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"consumer","private":true}\n');
  run('npm', ['install', '--silent', '--no-audit', '--no-fund', `next@${major}`, 'react@19', 'react-dom@19', join(work, tarball)], dir);

  const fakeApi = `http://127.0.0.1:${await listen(api)}`;
  const wanted = process.env.VARIANTS?.split(',') ?? Object.keys(VARIANTS);
  for (const id of wanted) {
    const variant = VARIANTS[id];
    assert.ok(variant, `no variant "${id}" for Next.js ${major}`);
    for (const stale of ['proxy.js', 'middleware.js', '.next']) rmSync(join(dir, stale), { recursive: true, force: true });
    writeFileSync(join(dir, variant.file), [
      "import { guard } from './guard.js';",
      `export const ${variant.name} = guard;`,
      `export const config = { ${variant.config ?? ''}matcher: ['/', '/((?!_next/static|_next/image|api/open).*)'] };`,
      '',
    ].join('\n'));
    const label = `Next.js ${major}, ${variant.file}, ${variant.runtime} runtime${variant.base ? `, basePath ${variant.base}` : ''}`;
    console.log(`${label}: building`);
    env.TEST_BASE_PATH = variant.base ?? '';
    run(process.execPath, ['node_modules/next/dist/bin/next', 'build'], dir);
    await check(dir, variant, fakeApi);
    console.log(`${label}: ok`);
  }
} finally {
  api.closeAllConnections();
  api.close();
  rmSync(work, { recursive: true, force: true });
}
