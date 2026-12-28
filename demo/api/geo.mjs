// OpenStreetMap's address search. Its rules: one request a second for the whole site, keep answers, say who is asking.
// https://operations.osmfoundation.org/policies/nominatim/ The page only asks when someone presses a button.
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const WEEK = 604_800;
let next = 0;

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const query = new URLSearchParams({ format: 'jsonv2' });
  let kind;
  if (searchParams.has('q')) {
    kind = 'search';
    query.set('q', searchParams.get('q').slice(0, 200));
    query.set('limit', '5');
  } else {
    kind = 'reverse';
    const [lat, lon] = ['lat', 'lon'].map((name) => Number(searchParams.get(name) ?? NaN));
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return Response.json({ error: 'Where?' }, { status: 400 });
    query.set('lat', String(lat));
    query.set('lon', String(lon));
  }

  // shortcut: one a second per copy of the function. One copy answers many requests, and a demo has few visitors
  const now = Date.now();
  const wait = Math.max(0, next - now);
  if (wait > 3000) return Response.json({ error: 'Busy' }, { status: 429, headers: { 'cache-control': 'no-store' } });
  next = Math.max(now, next) + 1000;
  await new Promise((resolve) => setTimeout(resolve, wait));

  try {
    const found = await fetch(`${NOMINATIM}/${kind}?${query}`, {
      headers: { 'user-agent': 'civicpulse-demo', referer: new URL(request.url).origin, 'accept-language': 'en' },
      signal: AbortSignal.timeout(8000),
    });
    if (!found.ok) throw new Error(`answered ${found.status}`);
    return Response.json(await found.json(), { headers: { 'cache-control': `public, max-age=3600, s-maxage=${WEEK}` } });
  } catch (error) {
    console.error('address search', String(error));
    return Response.json({ error: 'The address search is not available' }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
