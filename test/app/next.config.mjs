export default {
  basePath: process.env.TEST_BASE_PATH || undefined,
  outputFileTracingRoot: import.meta.dirname,
  turbopack: { root: import.meta.dirname },
  experimental: { cpus: 1 },
};
