// The same typings from an ES module with Node-style resolution (module "nodenext").
import { NextResponse, type NextRequest } from 'next/server.js';
import { createIpwho, blockCountries } from '@ipwho/nextjs';

const ipwho = createIpwho({ skip: (request) => request.nextUrl.pathname === '/health' });
// @ts-expect-error request is a NextRequest, not "any"
createIpwho({ skip: (request) => request.notAThing === true });

export const proxy: (request: NextRequest) => Promise<Response> = ipwho.proxy({
  rules: [blockCountries(['KP'], { onBlock: (request) => NextResponse.redirect(new URL('/sorry', request.url)) })],
});
