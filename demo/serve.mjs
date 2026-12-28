// Shows dist/ as Vercel does, with the rules of vercel.json. For looking at it here, and for the browser tests.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { GET as geo } from './api/geo.mjs';
import { GET as visit } from './api/visit.mjs';
import config from './vercel.json' with { type: 'json' };

const dist = path.join(import.meta.dirname, 'dist');
const port = Number(process.env.PORT ?? 4300);
const functions = { '/api/visit': visit, '/api/geo': geo };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.png': 'image/png' };
const matches = (source, pathname) => new RegExp(`^${source}$`).test(pathname);

async function file(pathname) {
  const name = path.join(dist, pathname);
  if (!name.startsWith(dist)) return null;
  const found = await stat(name).catch(() => null);
  if (found?.isDirectory()) return pathname.endsWith('/') ? file(`${pathname}index.html`) : null;
  return found ? { body: await readFile(name), type: types[path.extname(name)] ?? 'application/octet-stream' } : null;
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);
  for (const { source, headers } of config.headers) {
    if (matches(source, pathname)) for (const { key, value } of headers) res.setHeader(key, value);
  }
  if (functions[pathname]) {
    const answer = await functions[pathname](new Request(url, { headers: req.headers }));
    answer.headers.forEach((value, key) => res.setHeader(key, value));
    res.writeHead(answer.status).end(Buffer.from(await answer.arrayBuffer()));
    return;
  }
  const rewrite = config.rewrites.find(({ source }) => matches(source, pathname));
  const found = (await file(pathname)) ?? (rewrite && (await file(rewrite.destination)));
  if (!found) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  res.writeHead(200, { 'content-type': found.type }).end(found.body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
