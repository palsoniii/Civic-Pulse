import { randomInt } from 'node:crypto';
import { answer, choose, share } from '../traffic.mjs';

// The router in front of the two versions. It keeps nothing: the split comes with every request, from the browser of
// whoever is looking at the release console, so nobody can change what someone else sees.
//   /api/visit?green=10&path=/dashboard   one visitor. Says which version answered
// Vercel's firewall limits how often one address may ask (see the README). A refusal in here would cost as much as an answer
export function GET(request) {
  const url = new URL(request.url);
  const green = share(url.searchParams.get('green'));
  const headers = { 'cache-control': 'no-store' };
  const version = choose(green, randomInt(100));
  const status = answer(version, url.searchParams.get('broken') === '1', url.searchParams.get('path') ?? '/');
  return Response.json({ version }, { status, headers });
}
