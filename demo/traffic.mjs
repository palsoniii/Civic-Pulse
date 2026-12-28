// How one request finds its version. Used by api/visit.mjs, and tested without a server.

/** The page that the broken version cannot show. The test before the switch does not open it, as in the real cluster */
export const BROKEN_PATH = '/complaints/new';

/** @param {number} green share of visitors for Green, 0 to 100  @param {number} ticket 0 up to 100, 100 excluded */
export const choose = (green, ticket) => (ticket < green ? 'green' : 'blue');

/** @param {'blue' | 'green'} version  @param {boolean} broken  @param {string} path */
export const answer = (version, broken, path) => (version === 'green' && broken && path === BROKEN_PATH ? 500 : 200);

/** "10" → 10. Anything that is no share counts as 0, so a bad request can only reach the old version */
export function share(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 100 ? number : 0;
}
