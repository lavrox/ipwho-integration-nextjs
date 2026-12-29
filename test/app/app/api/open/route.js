import { ipwho } from '../../../lib/ipwho.js';

export async function GET(request) {
  return Response.json(await ipwho.lookup(request.headers));
}
