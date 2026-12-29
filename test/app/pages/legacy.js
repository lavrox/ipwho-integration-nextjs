import { ipwho } from '../lib/ipwho.js';

export async function getServerSideProps({ req }) {
  const { countryCode } = await ipwho.lookup(req.headers);
  return { props: { countryCode } };
}

export default function Legacy({ countryCode }) {
  return <p data-country={countryCode ?? 'none'}>LEGACY-CONTENT</p>;
}
