import { headers } from 'next/headers';
import { ipwho } from '../lib/ipwho.js';

export default async function Home() {
  const { countryCode } = await ipwho.lookup(await headers());
  return <p data-country={countryCode ?? 'none'}>Home</p>;
}
