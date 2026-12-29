# Contributing to @ipwho/nextjs

Notes for maintainers. To use the package, see the [README](README.md).

## Development

```bash
npm install
npm test                          # the proxy and lookup() on NextRequest objects, against a stand-in API
npm run test:types                # the TypeScript typings
npm run test:app                  # packs, installs into test/app, builds and starts it (Next.js 16)
NEXT_MAJOR=15 npm run test:app    # the same with Next.js 15
```

`test:app` needs the network for npm and memory for `next build`. `VARIANTS=proxy` runs one build only, and `APP_TEST_DIR` picks where it builds. To try the example, run `npm install --install-links && npm run dev` in `example/` with `IPWHO_API_KEY` set.

CI (`.github/workflows/ci.yml`) runs all of the above on every pull request: Next.js 15 on Node.js 20, and Next.js 16 on Node.js 22 and 24. It has no API key and makes no calls to api.ipwho.org. Nothing here has checked against the live API.

`test/reply-91.0.0.1.json` is a reply captured from the live API.

## Publishing to npm

From a fresh clone of `main`: `npm ci && npm test && npm publish --access public`. `prepublishOnly` runs the tests again. Before the first release, delete the "Until the first npm release" line from the README.

## Layout

`index.js` (the proxy, rules and `lookup()`) · `lookup.js` (addresses, the API call and its cache) · `index.d.ts` (types) · `test/` · `scripts/test-app.mjs` · `example/`. There is no build step, and the code uses web-standard APIs only, so that it runs in the Edge runtime: no `node:` imports.
