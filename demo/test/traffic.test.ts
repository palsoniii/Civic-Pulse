import { describe, expect, it } from 'vitest';
import { answer, BROKEN_PATH, choose, share } from '../traffic.mjs';
import { GET } from '../api/visit.mjs';

const visit = (query: string, headers: Record<string, string> = {}) => GET(new Request(`http://demo.test/api/visit?${query}`, { headers }));

describe('the split', () => {
  it('gives Green exactly its share of all tickets', () => {
    for (const green of [0, 10, 50, 100]) {
      const tickets = Array.from({ length: 100 }, (_, ticket) => choose(green, ticket));
      expect(tickets.filter((v) => v === 'green')).toHaveLength(green);
    }
  });
  it('never sends anyone to Green because of a bad number', () => {
    for (const bad of [null, '', 'x', '-1', '101', '10.5', 'Infinity']) expect(share(bad)).toBe(0);
    expect(share('10')).toBe(10);
  });
  it('breaks only one page, and only of Green', () => {
    expect(answer('green', true, BROKEN_PATH)).toBe(500);
    expect(answer('green', true, '/dashboard')).toBe(200);
    expect(answer('green', false, BROKEN_PATH)).toBe(200);
    expect(answer('blue', true, BROKEN_PATH)).toBe(200);
  });
});

describe('the function', () => {
  it('says who answered', async () => {
    expect(await visit('green=0').json()).toEqual({ version: 'blue' });
    const broken = visit(`green=100&broken=1&path=${BROKEN_PATH}`);
    expect(broken.status).toBe(500);
    expect(await broken.json()).toEqual({ version: 'green' });
    expect(broken.headers.get('cache-control')).toBe('no-store');
  });
  it('keeps a visitor on one version, and only ever moves them forward as the share grows', () => {
    const first = visit('green=50&open=1');
    const ticket = /ticket=(\d+)/.exec(first.headers.get('set-cookie')!)![1];
    const where = (green: number) => visit(`green=${green}&open=1`, { cookie: `other=1; ticket=${ticket}` }).headers.get('location');
    for (let i = 0; i < 20; i++) expect(where(50)).toBe(first.headers.get('location'));
    expect(where(0)).toBe('/blue/');
    expect(where(100)).toBe('/green/');
  });
});
