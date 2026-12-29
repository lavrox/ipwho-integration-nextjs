// Next.js helpers for the IPWho.org IP geolocation API.
// createIpwho() gives a Proxy (formerly Middleware) with country rules, and a
// way to read the visitor's country in server code.

// With the extension, so the file also loads in plain Node.js.
import { NextResponse } from 'next/server.js';

import { DAY, createFinder, deepFreeze, info, publicIp } from './lookup.js';

// Carries the proxy's answer to your server code. It is signed, so a visitor who
// sends the header on a path the proxy doesn't run on is ignored.
const RESULT_HEADER = 'x-ipwho-result';

// How old a signed answer may be. The proxy hands it straight to your server
// code, so anything older is being replayed.
const RESULT_LIFETIME_MS = 60_000;

const RULE = Symbol.for('ipwho.nextjs.rule');
const encoder = new TextEncoder();

export function createIpwho(options = {}) {
  const {
    apiKey,
    trustedProxies = 0,
    timeoutMs = 1500,
    cacheTtlMs = DAY,
    maxEntries = 10_000,
    getIp,
    skip,
    onError = (error) => console.warn(error.message),
    fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  } = options;

  if (apiKey !== undefined && typeof apiKey !== 'string') {
    throw new TypeError('ipwho: apiKey must be a string');
  }
  // A string from an environment variable would quietly break these.
  for (const [name, value, least] of [
    ['trustedProxies', trustedProxies, 0], ['timeoutMs', timeoutMs, 1],
    ['cacheTtlMs', cacheTtlMs, 0], ['maxEntries', maxEntries, 1],
  ]) {
    if (!Number.isInteger(value) || value < least) {
      throw new TypeError(`ipwho: ${name} must be a whole number of at least ${least}`);
    }
  }
  for (const [name, value] of [['getIp', getIp], ['skip', skip], ['onError', onError], ['fetch', fetchImpl]]) {
    if (value !== undefined && typeof value !== 'function') throw new TypeError(`ipwho: ${name} must be a function`);
  }

  function report(code, status, message = `lookup failed (${code}${status ? `, HTTP ${status}` : ''})`) {
    const error = new Error(`ipwho: ${message}`);
    error.code = code;
    error.status = status;
    try {
      // An async logger that fails must not become an unhandled rejection.
      Promise.resolve(onError(error)).catch(() => {});
    } catch {
      // A broken logger must not break the request.
    }
  }

  const find = createFinder({ timeoutMs, cacheTtlMs, maxEntries, fetchImpl, report });
  let warnedNoPublicIp = false;
  let signing; // { key, hmac }, made on first use

  // The key is read on first use, not when the file is loaded: `next build`
  // loads your files and often runs without secrets.
  async function secrets() {
    if (signing) return signing;
    const key = (apiKey ?? process.env.IPWHO_API_KEY ?? '').trim();
    if (!key) {
      throw new Error('ipwho: set IPWHO_API_KEY or pass { apiKey }. Free key: https://www.ipwho.org/free-plan');
    }
    const hmac = await crypto.subtle.importKey(
      'raw', encoder.encode(`ipwho-nextjs:${key}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
    );
    signing = { key, hmac };
    return signing;
  }

  async function sign(result) {
    const { hmac } = await secrets();
    const payload = encodeURIComponent(JSON.stringify({ at: Date.now(), result }));
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, encoder.encode(payload)));
    const hex = Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex}.${payload}`;
  }

  /** The result in a header this app signed in the last minute, or null. */
  async function verify(value) {
    const match = /^([0-9a-f]{64})\.(.+)$/.exec(value ?? '');
    if (!match) return null;
    const { hmac } = await secrets();
    const signature = Uint8Array.from(match[1].match(/../g), (byte) => parseInt(byte, 16));
    const ok = await crypto.subtle.verify('HMAC', hmac, signature, encoder.encode(match[2]));
    if (!ok) return null;
    const { at, result } = JSON.parse(decodeURIComponent(match[2]));
    // Either way round, because the two clocks may differ a little.
    return Math.abs(Date.now() - at) <= RESULT_LIFETIME_MS ? deepFreeze(result) : null;
  }

  // Counts from the right of X-Forwarded-For: each proxy you control adds the
  // address it saw at the end. Anything to the left of that is the visitor's word.
  function forwardedIp(headers) {
    if (!trustedProxies) return undefined;
    return headers.get('x-forwarded-for')?.split(',').at(-trustedProxies)?.trim();
  }

  async function resolve(headers) {
    const { key } = await secrets();
    const ip = publicIp(await (getIp ?? forwardedIp)(headers));
    if (!ip) {
      // A forwarded request with no public address usually means a proxy setting
      // is wrong, and then no visitor's country is ever known. Next.js adds the
      // header itself from the connection, so a lone loopback address is just
      // your own machine.
      const forwarded = headers.get('x-forwarded-for');
      if (!warnedNoPublicIp && forwarded && !/^\s*(127\.[\d.]+|::1|::ffff:127\.[\d.]+)\s*$/i.test(forwarded)) {
        warnedNoPublicIp = true;
        report('no_public_ip', undefined, 'no public address for a forwarded request. Check trustedProxies or getIp.');
      }
      return info(null, null, 'no_public_ip');
    }
    const result = await find(key, ip);
    // Addresses in one IPv6 block share an answer, so put this visitor's own on it.
    return result.ip === ip ? result : Object.freeze({ ...result, ip });
  }

  /**
   * The information about the visitor, for server code. Uses the proxy's answer
   * when there is one, and looks the address up itself when there is not.
   */
  async function lookup(headers) {
    const source = toHeaders(headers);
    return (await verify(source.get(RESULT_HEADER))) ?? resolve(source);
  }

  /** A Next.js proxy (middleware) function. */
  function proxy({ rules = [], onAllow } = {}) {
    if (!Array.isArray(rules) || !rules.every((rule) => rule?.[RULE])) {
      throw new TypeError('ipwho: rules must be a list made with blockCountries() and allowCountries()');
    }
    if (onAllow !== undefined && typeof onAllow !== 'function') {
      throw new TypeError('ipwho: onAllow must be a function');
    }

    return async function ipwhoProxy(request) {
      await secrets(); // a missing key stops here, before anything is let through
      const result = skip && (await skip(request)) ? info(null, null, 'skipped') : await resolve(request.headers);

      const path = normalisePath(request.nextUrl.pathname);
      for (const rule of rules) {
        if (rule.matches(path) && rule.refuses(result.countryCode)) return refusal(rule, request, result);
      }

      const headers = new Headers(request.headers);
      headers.set(RESULT_HEADER, await sign(result)); // replaces anything the visitor sent
      const response = await onAllow?.(request, result, headers);
      return response ?? NextResponse.next({ request: { headers } });
    };
  }

  return Object.freeze({ proxy, lookup });
}

/** Accepts `await headers()`, `request.headers` or a Pages Router `req.headers`. */
function toHeaders(value) {
  if (typeof value?.get === 'function') return value;
  if (!value || typeof value !== 'object' || value.headers) {
    throw new TypeError('ipwho: pass the request headers, for example lookup(await headers())');
  }
  const headers = new Headers();
  for (const [name, entry] of Object.entries(value)) {
    if (name.startsWith(':') || entry === undefined) continue; // HTTP/2 pseudo-headers
    for (const item of [entry].flat()) headers.append(name, item);
  }
  return headers;
}

async function refusal(rule, request, result) {
  if (!rule.onBlock) {
    return new NextResponse('Sorry, this is not available in your country.', {
      status: rule.status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
    });
  }
  const response = await rule.onBlock(request, result);
  // Returning nothing would let the visitor through.
  if (!(response instanceof Response)) throw new TypeError('ipwho: onBlock must return a response');
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  return new NextResponse(response.body, { status: response.status, statusText: response.statusText, headers });
}

// Rules are matched without regard to case, percent-encoding or doubled slashes,
// so that another spelling of a guarded path is guarded too.
function normalisePath(pathname) {
  const decoded = pathname.replace(/(%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  return decoded
    .replace(/[\\/]+/g, '/')
    .toLowerCase()
    // The addresses a page's parts are served from count as the page.
    .replace(/\.segments\/.+\.segment(\.rsc)?$/, '')
    .replace(/\.rsc$/, '')
    .replace(/(.)\/$/, '$1');
}

function pathMatcher(path, name) {
  if (path === undefined) return () => true;
  const paths = [path].flat().map((value) => {
    // Matcher syntax would silently match nothing, and the rule would never run.
    if (typeof value !== 'string' || !value.startsWith('/') || /[*:?#()[\]{}]/.test(value)) {
      throw new TypeError(`${name}: path "${value}" must be a plain path such as "/shop" (it covers what is under it)`);
    }
    return normalisePath(value);
  });
  if (!paths.length) throw new TypeError(`${name}: the path list is empty, so the rule would never run`);
  return (current) => paths.some((p) => p === '/' || current === p || current.startsWith(`${p}/`));
}

function countrySet(codes, name) {
  if (!Array.isArray(codes)) throw new TypeError(`${name}: pass an array of two-letter country codes`);
  const set = new Set();
  for (const value of codes) {
    const code = String(value).trim().toUpperCase();
    if (!code) continue;
    if (code === 'UK') throw new TypeError(`${name}: use "GB" for the United Kingdom`);
    if (code === 'EU') throw new TypeError(`${name}: "EU" is not a country. List each one`);
    if (!/^[A-Z]{2}$/.test(code)) throw new TypeError(`${name}: "${value}" is not a two-letter country code`);
    set.add(code);
  }
  return set;
}

function rule(name, isListed, options) {
  const { path, unknown = 'allow', status = 403, onBlock } = options;
  if (unknown !== 'allow' && unknown !== 'block') {
    throw new TypeError(`${name}: unknown must be "allow" or "block"`);
  }
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new TypeError(`${name}: status must be a whole number from 400 to 599`);
  }
  if (onBlock !== undefined && typeof onBlock !== 'function') {
    throw new TypeError(`${name}: onBlock must be a function`);
  }
  return Object.freeze({
    [RULE]: true,
    matches: pathMatcher(path, name),
    refuses: (code) => (code ? isListed(code) : unknown === 'block'),
    status,
    onBlock,
  });
}

/** A proxy rule that refuses visitors from the listed countries. */
export function blockCountries(codes, options = {}) {
  const set = countrySet(codes, 'blockCountries');
  return rule('blockCountries', (code) => set.has(code), options);
}

/** A proxy rule that lets through only visitors from the listed countries (see `unknown`). */
export function allowCountries(codes, options = {}) {
  const set = countrySet(codes, 'allowCountries');
  if (!set.size) throw new TypeError('allowCountries: the list is empty, which would block every country');
  return rule('allowCountries', (code) => !set.has(code), options);
}
