import { BROKEN_PATH } from '../traffic.mjs';

export type Version = 'blue' | 'green';
export type Mode = 'blue-green' | 'canary';

/** What came back for one request */
export interface Answer {
  version: Version;
  failed: boolean;
}
export interface Tally {
  blue: number;
  green: number;
  /** Errors. Only Green can have any */
  failed: number;
}
export interface Release {
  mode: Mode;
  /** `off` until it is released */
  green: 'off' | 'good' | 'broken';
  /** The share of visitors for Green that is set, in percent */
  split: number;
  /** Blue-green only: nobody is switched to a version that was not tested */
  tested: boolean;
  /** The last visitors, as measured */
  measured: Tally | null;
  log: { at: string; text: string }[];
}

export const start = (mode: Mode = 'blue-green'): Release => ({ mode, green: 'off', split: 0, tested: false, measured: null, log: [] });

/** The rule of the real cluster (infra/kubernetes/chart): more than 2% errors is too many */
export const MAX_ERROR_PERCENT = 2;
/** One error among two requests would say nothing yet */
export const MIN_REQUESTS = 10;

export const PATHS = ['/dashboard', '/complaints', '/admin', BROKEN_PATH];

export const count = (answers: Answer[]): Tally => ({
  blue: answers.filter((a) => a.version === 'blue').length,
  green: answers.filter((a) => a.version === 'green').length,
  failed: answers.filter((a) => a.failed).length,
});

export const errorPercent = ({ green, failed }: Tally) => (green ? Math.round((failed / green) * 100) : 0);

export const isBad = (tally: Tally) => tally.green >= MIN_REQUESTS && (tally.failed / tally.green) * 100 > MAX_ERROR_PERCENT;

export type Step = 'release' | 'test' | 'switch' | '10' | '50' | '100' | 'rollback';

export const STEPS: Record<Mode, { step: Step; label: string }[]> = {
  'blue-green': [
    { step: 'release', label: 'Release Green' },
    { step: 'test', label: 'Test it' },
    { step: 'switch', label: 'Switch everyone' },
    { step: 'rollback', label: 'Roll back' },
  ],
  canary: [
    { step: '10', label: '10% to Green' },
    { step: '50', label: '50% to Green' },
    { step: '100', label: '100% to Green' },
    { step: 'rollback', label: 'Roll back' },
  ],
};

/** Which buttons can be pressed now */
export function can(step: Step, { mode, green, split, tested }: Release): boolean {
  if (mode === 'blue-green') {
    if (step === 'release') return green === 'off';
    if (step === 'test') return green !== 'off' && split === 0;
    if (step === 'switch') return tested && split === 0;
  }
  if (step === '10') return green === 'off';
  if (step === '50') return split === 10;
  if (step === '100') return split === 50;
  return step === 'rollback' && split > 0;
}

/** What is going on, in a sentence or two */
export function status(release: Release): { text: string; bad?: boolean } {
  const { mode, green, split, tested, measured } = release;
  const errors = measured && isBad(measured) ? `${measured.failed} of ${measured.green} visitors on Green got an error` : undefined;
  if (green === 'off') {
    return errors
      ? { text: `Green was broken: ${errors}. The page noticed and rolled back by itself. Everyone is on Blue again.`, bad: true }
      : { text: `Everyone uses Blue. ${mode === 'canary' ? 'Give Green its first 10% of visitors.' : 'Release Green to start.'}` };
  }
  if (green === 'broken' && split > 0) return { text: errors ? `${errors}. Rolling back…` : 'Watching Green for errors…', bad: !!errors };
  if (split === 100) return { text: 'Everyone uses Green. Roll back to return to Blue.' };
  if (split > 0) return { text: `${split}% of visitors use Green. Send visitors to check it, then give it more, or roll back.` };
  return { text: tested ? 'Green passed its test. You can switch everyone to it.' : 'Green runs next to Blue, but no visitor gets it yet. Test it first.' };
}

const clock = (at: Date) => at.toLocaleTimeString('en-GB');
export const note = (release: Release, text: string, at = new Date()): Release => ({
  ...release,
  log: [{ at: clock(at), text }, ...release.log].slice(0, 30),
});

/** The new state after a button. `test` is not here: it depends on answers, see `afterTest` */
export function press(step: Exclude<Step, 'test'>, release: Release, broken = false, at = new Date()): Release {
  const green = broken ? 'broken' : 'good';
  const name = broken ? 'A broken Green' : 'Green';
  const move = (change: Partial<Release>, text: string) => note({ ...release, measured: null, ...change }, text, at);
  switch (step) {
    case 'release':
      return move({ green, split: 0, tested: false }, `${name} is released next to Blue. 0% of visitors`);
    case 'switch':
      return move({ split: 100 }, 'Everyone is switched to Green');
    case '10':
      return move({ green, split: 10 }, `${name} gets 10%`);
    case '50':
    case '100':
      return move({ split: Number(step) }, `Green gets ${step}%`);
    case 'rollback':
      return move({ green: 'off', split: 0, tested: false }, 'Rolled back. Everyone is on Blue');
  }
}

export function afterTest(release: Release, tally: Tally, at = new Date()): Release {
  const passed = tally.green > 0 && tally.failed === 0;
  return note({ ...release, tested: passed }, passed ? `Test passed: ${tally.green} of ${tally.green} requests to the dashboard answered` : 'Test failed', at);
}

/** Goes back to Blue because of what was measured. Keeps the measurement, so people can see why */
export function giveUp(release: Release, tally: Tally, seconds: number, at = new Date()): Release {
  const rate = errorPercent(tally);
  const all = tally.blue + tally.green;
  return note(
    { ...release, green: 'off', split: 0, tested: false, measured: tally },
    `Error rate of Green ${rate}%, rolled back after ${seconds.toFixed(1)} s. ${tally.failed} of ${all} requests failed`,
    at
  );
}
