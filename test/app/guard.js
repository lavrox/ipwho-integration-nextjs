import { NextResponse } from 'next/server';
import { blockCountries, allowCountries } from '@ipwho/nextjs';
import { ipwho } from './lib/ipwho.js';

export const guard = ipwho.proxy({
  rules: [
    blockCountries(['FR']), // every path: the home page included
    blockCountries(['DE'], { path: ['/shop', '/legacy'] }),
    allowCountries(['AU', 'NZ'], { path: '/members', unknown: 'block' }),
    blockCountries(['DE'], { path: '/legal', status: 451 }),
    blockCountries(['DE'], {
      path: '/elsewhere',
      onBlock: (request) => {
        const url = request.nextUrl.clone(); // keeps the basePath
        url.pathname = '/sorry';
        return NextResponse.rewrite(url);
      },
    }),
  ],
  onAllow: (request, info, requestHeaders) => {
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    // Says which runtime ran the function.
    response.headers.set('x-test-runtime', typeof EdgeRuntime === 'string' ? 'edge' : 'nodejs');
    return response;
  },
});
