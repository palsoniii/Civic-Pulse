import { describe, expect, it } from 'vitest';
import { afterTest, can, count, errorPercent, giveUp, isBad, press, start, status, STEPS, type Release } from '../console/release';

const at = new Date('2026-01-01T12:04:10');
const open = (release: Release) => STEPS[release.mode].map(({ step }) => step).filter((step) => can(step, release));

describe('blue-green', () => {
  it('goes one step after the other', () => {
    let release = start('blue-green');
    expect(open(release)).toEqual(['release']);
    release = press('release', release, false, at);
    expect(release.split).toBe(0);
    expect(open(release)).toEqual(['test']); // no switch without a test
    release = afterTest(release, { blue: 0, green: 10, failed: 0 }, at);
    expect(open(release)).toEqual(['test', 'switch']);
    release = press('switch', release, false, at);
    expect(release.split).toBe(100);
    expect(open(release)).toEqual(['rollback']);
    release = press('rollback', release, false, at);
    expect(release).toMatchObject({ split: 0, green: 'off' });
    expect(open(release)).toEqual(['release']);
  });
  it('does not switch to a version that failed its test', () => {
    const release = afterTest(press('release', start(), false, at), { blue: 0, green: 10, failed: 1 }, at);
    expect(can('switch', release)).toBe(false);
  });
});

describe('canary', () => {
  it('goes 10, 50, 100, and back from everywhere', () => {
    let release = start('canary');
    for (const [step, share] of [['10', 10], ['50', 50], ['100', 100]] as const) {
      expect(open(release)).toContain(step);
      release = press(step, release, false, at);
      expect(release.split).toBe(share);
      expect(can('rollback', release)).toBe(true);
    }
    expect(release.log.at(-1)).toEqual({ at: '12:04:10', text: 'Green gets 10%' });
  });
});

describe('taking a bad version back', () => {
  it('needs more than 2% errors, and enough requests to tell', () => {
    expect(isBad({ blue: 0, green: 9, failed: 9 })).toBe(false);
    expect(isBad({ blue: 0, green: 100, failed: 2 })).toBe(false);
    expect(isBad({ blue: 0, green: 100, failed: 3 })).toBe(true);
    expect(isBad({ blue: 100, green: 0, failed: 0 })).toBe(false);
  });
  it('measures errors against the requests Green got', () => {
    const tally = count([
      { version: 'green', failed: true }, { version: 'green', failed: false }, { version: 'blue', failed: false }, { version: 'blue', failed: false },
    ]);
    expect(tally).toEqual({ blue: 2, green: 2, failed: 1 });
    expect(errorPercent(tally)).toBe(50);
  });
  it('puts everyone on Blue and says what it cost', () => {
    const release = giveUp(press('10', start('canary'), true, at), { blue: 90, green: 12, failed: 3 }, 5.04, at);
    expect(release).toMatchObject({ green: 'off', split: 0 });
    expect(release.log[0].text).toBe('Error rate of Green 25%, rolled back after 5.0 s. 3 of 102 requests failed');
  });
  it('explains it until there is something newer to say', () => {
    const broken = press('10', start('canary'), true, at);
    expect(status(broken)).toMatchObject({ text: 'Watching Green for errors…', bad: false });
    const measured = { blue: 90, green: 12, failed: 3 };
    expect(status({ ...broken, measured })).toEqual({ text: '3 of 12 visitors on Green got an error. Rolling back…', bad: true });
    const after = giveUp(broken, measured, 5, at);
    expect(status(after).text).toContain('rolled back by itself. Everyone is on Blue again');
    expect(status({ ...after, measured: { blue: 100, green: 0, failed: 0 } }).text).toContain('Everyone uses Blue');
  });
});
