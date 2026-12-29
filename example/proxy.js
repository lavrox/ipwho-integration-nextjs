import { blockCountries, allowCountries } from '@ipwho/nextjs';
import { ipwho } from './lib/ipwho.js';

export const proxy = ipwho.proxy({
  rules: [
    // Refused for the listed countries.
    blockCountries(['AQ'], { path: '/shop' }),
    // Only for Australia and New Zealand, and refused when the country is unknown.
    allowCountries(['AU', 'NZ'], { path: '/anz', unknown: 'block' }),
  ],
});

// '/' is listed too: with basePath or i18n, the second pattern misses the home page.
export const config = { matcher: ['/', '/((?!_next/static|_next/image|favicon.ico).*)'] };
