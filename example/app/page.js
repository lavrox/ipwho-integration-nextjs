import { headers } from 'next/headers';
import { ipwho } from '../lib/ipwho.js';

export default async function Home() {
  const { countryCode, currency, timezone, isVpn, isTor, error } = await ipwho.lookup(await headers());
  return <pre>{JSON.stringify({ countryCode, currency, timezone, isVpn, isTor, error }, null, 2)}</pre>;
}
