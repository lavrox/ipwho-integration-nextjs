// Compiled by "npm run test:types", never run: the typings match how the package is used.
import { NextResponse, type NextRequest } from 'next/server';
import { createIpwho, blockCountries, allowCountries, type IpwhoInfo } from '@ipwho/nextjs';

const ipwho = createIpwho();
createIpwho({ apiKey: 'k', trustedProxies: 1, timeoutMs: 500, skip: (request) => request.nextUrl.pathname === '/health' });
createIpwho({ getIp: (headers) => headers.get('x-real-ip'), onError: (error) => console.log(error.code, error.status) });
createIpwho({ getIp: async () => undefined, skip: async () => false, fetch: (url, init) => fetch(url, init) });

export const proxy: (request: NextRequest) => Promise<Response> = ipwho.proxy({
  rules: [
    blockCountries(['KP'], { status: 451, unknown: 'block', path: ['/a', '/b'] }),
    allowCountries(['AU', 'NZ'], { path: '/c', onBlock: (request) => NextResponse.redirect(new URL('/sorry', request.url)) }),
  ],
  onAllow: (request, info, requestHeaders) =>
    info.currency ? NextResponse.next({ request: { headers: requestHeaders } }) : undefined,
});
export const bare = ipwho.proxy();

export async function GET(request: Request) {
  const info: IpwhoInfo = await ipwho.lookup(request.headers);
  const code: string | null = info.countryCode;
  const postal: string | null | undefined = info.data?.geoLocation?.postal_Code;
  // @ts-expect-error the reply is frozen
  if (info.data?.geoLocation) info.data.geoLocation.city = 'x';
  return Response.json({ code, postal });
}

export const pagesRouter = (req: { headers: Record<string, string | string[] | undefined> }) => ipwho.lookup(req.headers);

// @ts-expect-error request is a NextRequest, not "any"
createIpwho({ skip: (request) => request.notAThing === true });
// @ts-expect-error "unknown" takes only "allow" or "block"
blockCountries(['KP'], { unknown: 'deny' });
// @ts-expect-error a list, not a string
blockCountries('KP');
