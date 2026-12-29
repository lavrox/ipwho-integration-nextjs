import type { NextRequest } from 'next/server.js';

/** The `data` object of the API reply, with the API's own key names. */
export interface IpwhoData {
  geoLocation?: {
    continent: string | null;
    continentCode: string | null;
    country: string | null;
    countryCode: string | null;
    capital: string | null;
    region: string | null;
    regionCode: string | null;
    city: string | null;
    postal_Code: string | null;
    dial_code: string | null;
    is_in_eu: boolean;
    latitude: number | null;
    longitude: number | null;
    accuracy_radius: number | null;
  };
  /** `current_time` is removed, because the reply is cached. */
  timezone?: {
    time_zone: string | null;
    abbr: string | null;
    offset: number | null;
    is_dst: boolean | null;
    utc: string | null;
  };
  currency?: { code: string; symbol: string; name: string; name_plural: string } | null;
  security?: { isVpn: boolean; isTor: boolean; isThreat: 'low' | 'medium' | 'high' };
}

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export interface IpwhoInfo {
  /** The public address that was looked up, or null. */
  readonly ip: string | null;
  /** Two-letter code, for example "DE". */
  readonly countryCode: string | null;
  readonly country: string | null;
  /** null when the country is not known. */
  readonly isEU: boolean | null;
  /** Currency code, for example "EUR". */
  readonly currency: string | null;
  /** IANA time zone name, for example "Europe/Berlin". */
  readonly timezone: string | null;
  readonly isVpn: boolean | null;
  readonly isTor: boolean | null;
  readonly data: DeepReadonly<IpwhoData> | null;
  /**
   * null when the lookup answered. Otherwise "no_public_ip", "skipped",
   * "not_found", "timeout", "network_error", "bad_response", "http_<status>"
   * or the API's error code, such as "rate_limit_exceeded".
   */
  readonly error: string | null;
}

export interface IpwhoOptions {
  /** Default: process.env.IPWHO_API_KEY, read on first use. */
  apiKey?: string;
  /** Proxies you control that add to X-Forwarded-For. Default 0: the header is not trusted. */
  trustedProxies?: number;
  /** Longest a request waits for a lookup. Default 1500. */
  timeoutMs?: number;
  /** How long an answer is kept. Default 24 hours. */
  cacheTtlMs?: number;
  /** Most addresses kept in memory. Default 10000. */
  maxEntries?: number;
  /** Where the visitor's address comes from. Replaces trustedProxies. */
  getIp?: (headers: Headers) => string | null | undefined | Promise<string | null | undefined>;
  /** Proxy only: return true to make no lookup for this request. */
  skip?: (request: NextRequest) => boolean | Promise<boolean>;
  /** Called when a lookup fails. Default: console.warn. */
  onError?: (error: Error & { code: string; status?: number }) => void;
  /** Replaces the global fetch, for tests or an outbound proxy. */
  fetch?: typeof fetch;
}

export interface CountryRuleOptions {
  /** The path the rule covers, with everything under it. Default: every path the proxy runs on. */
  path?: string | readonly string[];
  /** What to do when the country is not known. Default "allow". */
  unknown?: 'allow' | 'block';
  /** Status of a refusal, 400 to 599. Default 403; 451 means "unavailable for legal reasons". */
  status?: number;
  /** Send your own response instead. It must return one. */
  onBlock?: (request: NextRequest, info: IpwhoInfo) => Response | Promise<Response>;
}

/** Made by blockCountries() and allowCountries(), for `proxy({ rules })`. */
export interface CountryRule {
  readonly status: number;
}

export interface ProxyOptions {
  rules?: readonly CountryRule[];
  /**
   * For requests that pass the rules: return your own response, or nothing to
   * carry on. Give `requestHeaders` to a rewrite so server code reuses the answer.
   */
  onAllow?: (
    request: NextRequest,
    info: IpwhoInfo,
    requestHeaders: Headers,
  ) => Response | void | undefined | Promise<Response | void | undefined>;
}

export interface Ipwho {
  /** The function to export from proxy.ts (or middleware.ts). */
  proxy(options?: ProxyOptions): (request: NextRequest) => Promise<Response>;
  /** The information about the visitor, for server code. */
  lookup(headers: Headers | Record<string, string | string[] | undefined>): Promise<IpwhoInfo>;
}

export function createIpwho(options?: IpwhoOptions): Ipwho;
export function blockCountries(codes: readonly string[], options?: CountryRuleOptions): CountryRule;
export function allowCountries(codes: readonly string[], options?: CountryRuleOptions): CountryRule;
