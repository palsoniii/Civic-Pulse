import type { AppEvent } from "@civicpulse/shared-types";
import { startConsumer, type ConsumerConfig } from "./consumer";
import { HOUR_MS, type Database, type RawQueries } from "./database";
import { startLoop, type Worker } from "./worker";

/** Longer than events stay in a stream, so a replayed event is always recognised. */
const KEEP_PROCESSED_DAYS = 30;

/**
 * Runs `effect` at most once per event and group. The marker and the effect commit together, and a second
 * instance handling the same event waits for the first one's transaction, then does nothing.
 */
export async function processOnce<Tx extends RawQueries>(
  db: Database<Tx>,
  group: string,
  event: AppEvent,
  effect: (event: AppEvent, tx: Tx) => Promise<void>
): Promise<void> {
  await db.$transaction(async (tx) => {
    const isNew = await tx.$executeRawUnsafe(
      `INSERT INTO "ProcessedEvent" ("group", "eventId") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      group, event.event_id
    );
    if (isNew) await effect(event, tx);
  });
}

export interface EventHandlerConfig<Tx extends RawQueries> extends Omit<ConsumerConfig, "handler"> {
  db: Database<Tx>;
  effect: (event: AppEvent, tx: Tx) => Promise<void>;
  /** Runs once the effect is saved, at least once per event. For work outside the database, such as clearing a cache */
  afterCommit?: (event: AppEvent) => Promise<void>;
}

/** Consumes a stream, applying each event exactly once to this service's database. */
export function startEventHandler<Tx extends RawQueries>({ db, effect, afterCommit, ...config }: EventHandlerConfig<Tx>): Worker {
  const consumer = startConsumer({
    ...config,
    handler: async (event) => {
      await processOnce(db, config.group, event, effect);
      await afterCommit?.(event);
    },
  });
  const purge = startLoop("processed-events purge", HOUR_MS, async () => {
    await db.$executeRawUnsafe(
      `DELETE FROM "ProcessedEvent" WHERE "processedAt" < (now() AT TIME ZONE 'utc') - interval '${KEEP_PROCESSED_DAYS} days'`
    );
  });
  return { stop: async () => { await Promise.all([consumer.stop(), purge.stop()]); } };
}
