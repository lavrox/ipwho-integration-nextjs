# @ipwho/nextjs

IP geolocation for [Next.js](https://nextjs.org), using the [IPWho.org](https://www.ipwho.org) IP geolocation API. A Proxy (formerly Middleware) function and one call in server code give you the visitor's country, currency, time zone and VPN and Tor flags. Block or allow countries with a rule.

No dependencies beyond Next.js. Next.js 15.5 or 16, in the Node.js and Edge runtimes. Tested on Node.js 20 (Next.js 15) and 22 and 24 (Next.js 16). ES modules, with TypeScript types.

## Install

```bash
npm install @ipwho/nextjs
```

Until the first npm release, install from GitHub: `npm install github:lavrox/ipwho-integration-nextjs`.

## Set up

Get an API key from the [free plan](https://www.ipwho.org/free-plan) (2,000 lookups a day, no card), and keep it on your server, for example in `.env.local`:

```bash
IPWHO_API_KEY=your-key
```

Do not give it a `NEXT_PUBLIC_` name: that would put it in the browser.

## Use

Set it up once:

```js
// lib/ipwho.js
import { createIpwho } from '@ipwho/nextjs';

export const ipwho = createIpwho({
  trustedProxies: 1, // ONLY behind your own proxy: see "Behind a proxy"
});
```

Run it on each request, with any country rules:

```js
// proxy.js, beside app/ or pages/
import { blockCountries, allowCountries } from '@ipwho/nextjs';
import { ipwho } from './lib/ipwho';

export const proxy = ipwho.proxy({
  rules: [
    blockCountries(['AQ'], { path: '/shop' }),
    allowCountries(['AU', 'NZ'], { path: '/members' }),
  ],
});

export const config = { matcher: ['/', '/((?!_next/static|_next/image|favicon.ico).*)'] };
```

With Next.js 15, or to use the Edge runtime (the name is deprecated in Next.js 16), name the file `middleware.js` and write `export const middleware = ipwho.proxy(...)`.

Read the result in server code:

```js
// app/page.js
import { headers } from 'next/headers';
import { ipwho } from '../lib/ipwho';

export default async function Page() {
  const { countryCode, currency, timezone } = await ipwho.lookup(await headers());
  return <p>{countryCode} {currency} {timezone}</p>;
}
```

In a route handler use `ipwho.lookup(request.headers)`; in the Pages Router, `ipwho.lookup(req.headers)`. When the proxy ran for the request, `lookup()` uses its answer. When it did not, `lookup()` looks the address up itself, so it also works with no proxy file. The answer travels from the proxy in the `x-ipwho-result` request header, signed with your key and accepted for one minute, so a header a visitor makes up is ignored.

## What `lookup()` returns

For the address `91.0.0.1`:

| Field | Example | |
| --- | --- | --- |
| `ip` | `"91.0.0.1"` | The public address that was looked up. |
| `countryCode` | `"DE"` | Two-letter country code. |
| `country` | `"Germany"` | |
| `isEU` | `true` | Is the country in the EU. |
| `currency` | `"EUR"` | The currency of the country. |
| `timezone` | `"Europe/Berlin"` | IANA time zone name. |
| `isVpn` | `false` | VPN flag. |
| `isTor` | `false` | Tor flag. |
| `data` | `{ geoLocation, timezone, currency, security }` | The API's reply, with its own key names (for example `postal_Code`). |
| `error` | `null` | Why there is no answer, if there is none. |

Any field can be `null`. `region` and `city` often are. Location from an IP address is an estimate, and a visitor using a VPN can appear to be in another country. The VPN and Tor flags are basic signals, not a fraud check.

## Block or allow countries

```js
blockCountries(['AQ'])                                   // 403, on every path the proxy runs on
blockCountries(['AQ'], { path: ['/shop', '/cart'] })     // these paths and what is under them
blockCountries(['AQ'], { status: 451 })                  // your own status
allowCountries(['AU'], { unknown: 'block' })             // only these
blockCountries(['AQ'], {
  path: '/shop',
  onBlock: (request) => NextResponse.redirect(new URL('/not-available', request.url)), // your own response
})
```

`NextResponse` comes from `next/server`. Put the rules in `ipwho.proxy({ rules: [...] })`; every rule that covers the path must let the visitor through. A refusal is marked `Cache-Control: private, no-store`. If a rule covers every path, don't redirect to a page it also covers, or the browser goes round in circles: use `NextResponse.rewrite` instead, to a page with `export const dynamic = 'force-dynamic'`, because a rewrite to a prerendered page takes that page's caching.

Know where rules do and don't run:

- Only on paths your `matcher` includes. A path left out has no country rules. Keep the `'/'` entry: with `basePath` or Pages Router `i18n`, the other pattern does not match the home page.
- `path` is a plain path, without your `basePath`, matched without regard to case. With a `[locale]` segment in your routes, list each one (`/en/shop`, `/de/shop`).
- Rules see the address the visitor asked for, not where a `rewrites` entry in `next.config` sends it. `skipProxyUrlNormalize` changes the addresses the proxy sees, so leave it off.
- A Server Function (server action) can be called from another page's address. Check `countryCode` inside the action as well.
- Next.js marks a prerendered page as cacheable by a CDN. If a CDN or page cache can answer without running your app, your rules don't run, so don't let it cache the pages you guard.

## When there is no answer

**By default, a visitor whose country is unknown is let through**, by both `blockCountries` and `allowCountries`. This includes the case where your daily lookups have run out. Pass `unknown: 'block'` to refuse unknown visitors instead. That also refuses visitors on your own machine or private network, and every new visitor while lookups can't be made.

A country that is already known stays known: if a later lookup for that address fails or is refused, the last answer is used.

A failed lookup never fails the request (an error thrown by your own `getIp` or `skip` goes to Next.js's error handling). A missing key does fail it: the request gets an error, and nothing is let through. `error` says what happened:

| `error` | Meaning |
| --- | --- |
| `no_public_ip` | The address is private, local or missing. Nothing was sent. |
| `not_found` | The API does not recognise the address. |
| `skipped` | Your `skip` function returned true. |
| `timeout`, `network_error`, `bad_response`, `http_500`, `runtime_unavailable` and similar | The lookup failed. It is tried again after a minute. |
| `invalid_api_key`, `missing_entitlement`, `rate_limit_exceeded`, `burst_limit_exceeded` and other [API refusals](https://www.ipwho.org/docs/gettingstarted/errors) (401, 403, 429) | The API refused. The package stops calling for a minute (a second for the burst limit), then tries again. |

Failures are printed with `console.warn`. Pass `onError` to send them elsewhere. Your key is never in them.

## Behind a proxy

Next.js has no trusted-proxy setting, so the package has one: `trustedProxies`, the number of proxies you control that add to `X-Forwarded-For`. The address is counted from the right of that header. The default is `0`: the header is not trusted, and no country is known until you set this or `getIp`. Too low, and every visitor looks like your proxy: they all get no country, or the proxy's country, and no error says so. Too high, and a visitor can choose their own address and get past your rules.

`next start` with nothing in front keeps an `X-Forwarded-For` header the visitor sends, so leave `trustedProxies` at `0` there. To know your visitors' addresses, put a reverse proxy in front.

On a host that puts the address in its own header, pass `getIp`. Do this only when every request reaches your app through that host:

```js
createIpwho({ getIp: (headers) => headers.get('x-real-ip') });        // on Vercel
createIpwho({ getIp: (headers) => headers.get('cf-connecting-ip') }); // behind Cloudflare
```

See Vercel's [request headers](https://vercel.com/docs/headers/request-headers) and Cloudflare's [HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/). The guide to [a visitor's real IP address](https://www.ipwho.org/guides/get-visitor-ip-address) covers common hosts.

## Lookups and caching

Each new visitor address uses one lookup (IPv6 addresses in the same /64 share one). The answer is kept in memory for 24 hours, and requests that arrive together share one lookup. A restart empties the cache, and each process or serverless instance keeps its own, as do the proxy and your server code: when `lookup()` runs where the proxy did not, it can use a second lookup for the same visitor. Bots have IP addresses too, so count their traffic when you choose a plan.

## Options

For `createIpwho()`:

| Option | Default | |
| --- | --- | --- |
| `apiKey` | `process.env.IPWHO_API_KEY` | Sent in the `X-API-Key` header, never in the URL. Read on first use, so `next build` works without it. |
| `trustedProxies` | `0` | See "Behind a proxy". |
| `timeoutMs` | `1500` | Longest a request waits for a lookup. |
| `cacheTtlMs` | 24 hours | How long an answer is kept. |
| `maxEntries` | `10000` | Most addresses kept in memory. |
| `getIp(headers)` | from `trustedProxies` | Where the visitor's address comes from. |
| `skip(request)` | none | Proxy only. Return true to make no lookup. Country rules then treat the country as unknown. |
| `onError(error)` | `console.warn` | Has `error.code` and `error.status`. |
| `fetch` | global `fetch` | For tests or an outbound proxy. |

For `ipwho.proxy()`:

| Option | Default | |
| --- | --- | --- |
| `rules` | `[]` | Made with `blockCountries(codes, options)` and `allowCountries(codes, options)`. |
| `onAllow(request, info, requestHeaders)` | none | Your own proxy logic for requests that pass. Return a response, or nothing to carry on. Give a rewrite `{ request: { headers: requestHeaders } }` so server code reuses the answer. |

## Keep the proxy's header in your app

Request headers the proxy adds travel with the request. `x-ipwho-result` holds the visitor's address and location, so do not send it to another origin: don't pass `requestHeaders` to a rewrite or `fetch` that goes elsewhere (delete the header first), and remember that an external `rewrites` entry in `next.config` forwards it too, unless the `matcher` leaves that path out.

## Privacy

The package sends visitors' IP addresses to IPWho.org. IP addresses can be personal data, so say so in your privacy notice.

## Links

- [IPWho.org](https://www.ipwho.org)
- [Free API key](https://www.ipwho.org/free-plan)
- [API documentation](https://www.ipwho.org/docs)
- [Block or redirect visitors by country in Node.js](https://www.ipwho.org/guides/block-countries-nodejs)
- [Source](https://github.com/lavrox/ipwho-integration-nextjs)

Built and run by [Lavrox](https://lavrox.com). MIT licence.
