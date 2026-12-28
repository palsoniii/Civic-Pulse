import { randomInt } from 'node:crypto';
import { answer, choose, share } from '../traffic.mjs';

// The router in front of the two versions. It keeps nothing: the split comes with every request, from the browser of
// whoever is looking at the release console, so nobody can change what someone else sees.
//   /api/visit?green=10&path=/dashboard   one visitor. Says which version answered
//   /api/visit?green=10&open=1            sends the browser to its version, the same one each time
// Vercel's firewall limits how often one address may ask (see the README). A refusal in here would cost as much as an answer
export function GET(request) {
  const url = new URL(request.url);
  const green = share(url.searchParams.get('green'));
  const headers = { 'cache-control': 'no-store' };

  if (url.searchParams.has('open')) {
    // A ticket for this browser, kept. So raising the share only ever moves people from Blue to Green
    const kept = /(?:^|; )ticket=(\d{1,2})(?:;|$)/.exec(request.headers.get('cookie') ?? '');
    const ticket = kept ? Number(kept[1]) : randomInt(100);
    return new Response(null, {
      status: 302,
      headers: {
        ...headers,
        location: `/${choose(green, ticket)}/`,
        'set-cookie': `ticket=${ticket}; Path=/api/visit; Max-Age=86400; HttpOnly; SameSite=Lax`,
      },
    });
  }

  const version = choose(green, randomInt(100));
  const status = answer(version, url.searchParams.get('broken') === '1', url.searchParams.get('path') ?? '/');
  return Response.json({ version }, { status, headers });
}
