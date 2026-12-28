import { count, isBad, PATHS, type Answer, type Release, type Tally } from './release';

/** One visitor, sent through the router (api/visit.mjs), which picks the version */
export async function visit(split: number, broken: boolean, path: string): Promise<Answer> {
  const query = new URLSearchParams({ green: String(split), broken: broken ? '1' : '0', path });
  const response = await fetch(`/api/visit?${query}`);
  if (response.status !== 200 && response.status !== 500) throw new Error(`The router answered ${response.status}`);
  const { version } = (await response.json()) as { version: Answer['version'] };
  return { version, failed: !response.ok };
}

const anyPath = () => PATHS[Math.floor(Math.random() * PATHS.length)];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends visitors, ten at a time, and reports after each ten */
export async function send(total: number, split: number, onProgress: (tally: Tally) => void, path?: string): Promise<Tally> {
  const answers: Answer[] = [];
  while (answers.length < total) {
    answers.push(...(await Promise.all(Array.from({ length: 10 }, () => visit(split, false, path ?? anyPath())))));
    onProgress(count(answers));
  }
  return count(answers);
}

/** 20 visitors a second on a broken Green, and a check every second. Ends after three bad checks in a row, or after 20 seconds */
export async function watch({ split }: Release, onProgress: (tally: Tally) => void): Promise<{ tally: Tally; seconds: number }> {
  const answers: Answer[] = [];
  const began = performance.now();
  let tally: Tally;
  let badChecks = 0;
  do {
    const second = Array.from({ length: 20 }, async (_, i) => {
      await pause(i * 50);
      answers.push(await visit(split, true, anyPath()));
      onProgress(count(answers));
    });
    await Promise.all(second);
    tally = count(answers);
    badChecks = isBad(tally) ? badChecks + 1 : 0;
  } while (badChecks < 3 && performance.now() - began < 20_000);
  return { tally, seconds: (performance.now() - began) / 1000 };
}
