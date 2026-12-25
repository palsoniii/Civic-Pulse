import { Histogram, onScrape, scrapeGauge } from "@civicpulse/shared-middleware";
import { createRedisClient } from "./client";
import type { RawQueries } from "./database";

// Every instance reports the same numbers for a stream or an outbox. Read them with max, never with sum.

export const handlerDuration = new Histogram({
  name: "event_handler_duration_seconds",
  help: "Time for one attempt to handle an event. Outcome: success, retry (failed, comes again) or dead (given up)",
  labelNames: ["stream", "group", "outcome"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
});

const lag = scrapeGauge("event_consumer_lag", "Events in the stream that the group has not read yet", ["stream", "group"]);
const pending = scrapeGauge("event_pending", "Events read by the group but not finished, including those waiting for a retry", ["stream", "group"]);
const dead = scrapeGauge("event_dead_letters", "Events in the dead-letter stream now", ["stream"]);
const deadAdded = scrapeGauge(
  "event_dead_letters_added",
  "Events ever added to the dead-letter stream. Redis keeps the count, so restarts and replays do not lower it", ["stream"]
);
const outboxWaiting = scrapeGauge("outbox_waiting", "Saved events that are not published yet", ["stream"]);
const outboxAge = scrapeGauge("outbox_oldest_age_seconds", "Age of the oldest saved event that is not published yet", ["stream"]);

const field = (fields: unknown[], name: string): unknown => fields[fields.indexOf(name) + 1];

export function watchConsumer(stream: string, group: string, deadStream: string): void {
  onScrape(async () => {
    const redis = createRedisClient();
    const [groups, inDead] = await Promise.all([
      redis.xinfo("GROUPS", stream) as Promise<unknown[][]>,
      redis.exists(deadStream).then((exists) => (exists ? redis.xinfo("STREAM", deadStream) as Promise<unknown[]> : null)),
    ]);
    const mine = groups.find((fields) => field(fields, "name") === group);
    if (mine) {
      // Redis does not always know the lag, for example after entries were deleted by hand
      const behind = field(mine, "lag");
      if (typeof behind === "number") lag.set({ stream, group }, behind);
      pending.set({ stream, group }, Number(field(mine, "pending")));
    }
    dead.set({ stream }, inDead ? Number(field(inDead, "length")) : 0);
    deadAdded.set({ stream }, inDead ? Number(field(inDead, "entries-added")) : 0);
  });
}

/** Call it in every process of a service, not only in its workers: the outbox fills up when those are gone. */
export function watchOutbox(db: RawQueries, stream: string): void {
  onScrape(async () => {
    const [row] = await db.$queryRawUnsafe<Array<{ waiting: number; age: number }>>(
      `SELECT count(*)::int AS waiting,
              coalesce(greatest(extract(epoch FROM (now() AT TIME ZONE 'utc') - min("createdAt")), 0), 0)::float8 AS age
       FROM "Outbox" WHERE NOT published`
    );
    outboxWaiting.set({ stream }, row.waiting);
    outboxAge.set({ stream }, row.age);
  });
}
