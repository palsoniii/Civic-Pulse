import { createLogger } from "@civicpulse/shared-middleware";

const logger = createLogger("shared-redis");

export interface Worker {
  /** Finishes the work in progress, starts nothing new, then resolves. */
  stop(): Promise<void>;
}

/** Runs `task` again and again, never overlapping. `task` returns true when there is more to do right away. */
export function startLoop(name: string, intervalMs: number, task: () => Promise<boolean | void>): Worker {
  let stopping = false;
  let wake: () => void = () => undefined;

  const run = async (): Promise<void> => {
    while (!stopping) {
      let more: boolean | void = false;
      try {
        more = await task();
      } catch (err) {
        logger.error("worker_failed", { worker: name, err: err instanceof Error ? err.message : String(err) });
      }
      if (more || stopping) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs);
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  };
  const done = run();

  return {
    async stop() {
      stopping = true;
      wake();
      await done;
    },
  };
}
