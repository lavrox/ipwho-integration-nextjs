import { createIpwho } from '@ipwho/nextjs';

// TRUSTED_PROXIES=1 lets an X-Forwarded-For header stand in for a visitor's
// address while you test. In production, set it to the number of proxies you
// really have.
export const ipwho = createIpwho({ trustedProxies: Number(process.env.TRUSTED_PROXIES || 0) });
