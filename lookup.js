// Address handling, the call to the IPWho.org API and its cache.
// Web-standard APIs only, so it runs in the Node.js and Edge runtimes.
// API reference: https://www.ipwho.org/docs

export const VERSION = '0.1.0';

const API_URL = 'https://api.ipwho.org/ip/';
const FIELDS = 'geoLocation,timezone,currency,security';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const DAY = 24 * 60 * MINUTE;

// Private, local and reserved ranges have no location, and asking about them
// still uses a lookup, so these are not sent.
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const ipv4Number = (ip) => ip.split('.').reduce((total, part) => total * 256 + Number(part), 0);
const NOT_PUBLIC_IPV4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([address, bits]) => [ipv4Number(address), 2 ** (32 - bits)]);

/** The eight 16-bit groups of an IPv6 address, or null if it is not one. */
function ipv6Groups(ip) {
  if (!/^[0-9a-f:.]+$/i.test(ip)) return null;
  let host;
  try {
    // The URL parser checks the address and writes it in one standard form.
    host = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head, tail] = host.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? [] : Array(8 - left.length - right.length).fill('0');
  return [...left, ...gap, ...right].map((group) => parseInt(group, 16));
}

function publicIpv6(g) {
  const zeros = (from, to) => g.slice(from, to).every((group) => group === 0);
  if (zeros(0, 7) && g[7] <= 1) return false; // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return false; // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return false; // fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return false; // ff00::/8
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return false; // 64:ff9b::/96
  return !(g[0] === 0x2001 && g[1] === 0x0db8); // 2001:db8::/32
}

/** Returns a public IP address in plain form, or null. */
export function publicIp(value) {
  let ip = String(value || '').trim();
  // Some load balancers add a port: 203.0.113.7:5555 or [2001:db8::1]:5555.
  ip = ip.replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/^([\d.]+):\d+$/, '$1');
  ip = ip.split('%')[0]; // zone ID
  if (ip.includes(':')) {
    const g = ipv6Groups(ip);
    if (!g) return null;
    const mapped = g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff;
    if (!mapped) return publicIpv6(g) ? ip : null;
    ip = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.');
  }
  if (!IPV4.test(ip)) return null;
  const n = ipv4Number(ip);
  return NOT_PUBLIC_IPV4.some(([start, size]) => n >= start && n < start + size) ? null : ip;
}

/**
 * IPv4 addresses are cached one by one. IPv6 addresses are cached by their /64,
 * the block one connection usually gets, so a visitor who changes address
 * inside it doesn't use up a lookup each time.
 */
function cacheKey(ip) {
  if (!ip.includes(':')) return ip;
  return `${ipv6Groups(ip).slice(0, 4).join(':')}::/64`;
}

export function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export function info(ip, data, error) {
  const geo = data?.geoLocation;
  const security = data?.security;
  return Object.freeze({
    ip,
    countryCode: geo?.countryCode ?? null,
    country: geo?.country ?? null,
    // With no country the API can still say is_in_eu: true, so it is not trusted.
    isEU: geo?.countryCode ? (geo.is_in_eu ?? null) : null,
    currency: data?.currency?.code ?? null,
    timezone: data?.timezone?.time_zone ?? null,
    isVpn: security?.isVpn ?? null,
    isTor: security?.isTor ?? null,
    data: data ?? null,
    error: error ?? null,
  });
}

/**
 * Returns `find(ip)`, which resolves to the information for one public address.
 * It never rejects. The cache is in memory and belongs to this finder.
 */
export function createFinder({ timeoutMs, cacheTtlMs, maxEntries, fetchImpl, report }) {
  // cacheKey -> { result: Promise<info>, known: info | undefined, expires: number }
  const cache = new Map();
  let paused = { until: 0, code: null }; // after a refusal that would only repeat

  async function request(key, ip, signal) {
    const res = await fetchImpl(`${API_URL}${ip}?get=${FIELDS}`, {
      // The key goes in a header, never in the URL. A redirect is refused so
      // the key can't be sent anywhere else.
      headers: { 'X-API-Key': key, 'User-Agent': `ipwho-nextjs/${VERSION}` },
      redirect: 'manual',
      // This module keeps its own cache, so Next.js must not keep the reply too.
      cache: 'no-store',
      signal,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  /** request() with a time limit that holds even if `fetch` ignores the signal. */
  async function requestInTime(key, ip) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error('timed out');
        error.name = 'TimeoutError';
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    try {
      return await Promise.race([request(key, ip, controller.signal), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Resolves to { result, ttl, answered }. A ttl of 0 means "ask again next
  // time". Never rejects.
  async function lookup(key, ip) {
    const fail = (code, ttl, status) => {
      report(code, status);
      return { result: info(ip, null, code), ttl, answered: false };
    };
    let status;
    let body;
    try {
      ({ status, body } = await requestInTime(key, ip));
    } catch (error) {
      // The error object is not passed on: it could carry request details.
      return fail(error?.name === 'TimeoutError' ? 'timeout' : 'network_error', MINUTE);
    }

    if (status === 200 && body?.success === true && body.data && typeof body.data === 'object') {
      // current_time is the time of the lookup; kept in a cache it would be wrong.
      if (body.data.timezone) delete body.data.timezone.current_time;
      return { result: info(ip, deepFreeze(body.data)), ttl: cacheTtlMs, answered: true };
    }
    // Only the API's own "no such address" reply counts. Any other 404 (a proxy
    // or routing fault) is a failure that is tried again.
    if (status === 404 && body?.success === false) {
      return { result: info(ip, null, 'not_found'), ttl: cacheTtlMs, answered: true };
    }

    const code = typeof body?.error === 'string' ? body.error : status === 200 ? 'bad_response' : `http_${status}`;
    if (status === 401 || status === 403 || status === 429) {
      const wait = code === 'burst_limit_exceeded' ? SECOND : MINUTE;
      // A burst reply that arrives late must not cut a longer pause short.
      if (Date.now() + wait > paused.until) paused = { until: Date.now() + wait, code };
      return fail(code, 0, status);
    }
    return fail(code, MINUTE, status);
  }

  return function find(key, ip) {
    const id = cacheKey(ip);
    const hit = cache.get(id);
    if (hit && hit.expires > Date.now()) return hit.result;
    // The last real answer. It is used when a new lookup can't be made, so a
    // failure doesn't turn a known country into an unknown one.
    const known = hit?.known;
    if (paused.until > Date.now()) return Promise.resolve(known ?? info(ip, null, paused.code));

    // The promise is cached, so requests that arrive together share one lookup.
    const entry = { expires: Infinity, known };
    entry.result = lookup(key, ip).then(({ result, ttl, answered }) => {
      entry.expires = Date.now() + ttl;
      if (answered) entry.known = result;
      return entry.known ?? result;
    });
    cache.delete(id);
    cache.set(id, entry);
    if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    return entry.result;
  };
}
