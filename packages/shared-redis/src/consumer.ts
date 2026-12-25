import { hostname } from "node:os";
import type { AppEvent } from "@civicpulse/shared-types";
import { createBlockingClient } from "./client";
import { startLoop, type Worker } from "./worker";

export interface ConsumerConfig {
  stream: string;
  group: string;
  /** Must be safe to run twice for one event: delivery is at least once. */
  handler: (event: AppEvent) => Promise<void>;
  /** Unique per running instance */
  consumer?: string;
  batchSize?: number;
  blockMs?: number;
  /** Wait before the first retry; it doubles each time */
  retryBaseMs?: number;
  maxAttempts?: number;
  /** Called before an event moves to the dead-letter stream, to record that it will not be handled */
  onGiveUp?: (event: AppEvent) => Promise<void>;
}

type Entry = [id: string, fields: string[] | null];
type PendingEntry = [id: string, consumer: string, idleMs: number, deliveries: number];

/** Marks a replayed message as meant for one group */
export const REPLAY_FOR = "replay_for";

export const deadLetterStream = (stream: string): string => `${stream}:dead`;

function parseEvent(fields: string[]): AppEvent {
  const at = fields.indexOf("data");
  if (at === -1) throw new Error("message has no data field");
  const event = JSON.parse(fields[at + 1]) as AppEvent | null;
  if (typeof event?.event_id !== "string" || typeof event.event_type !== "string") {
    throw new Error("message is not an event");
  }
  return event;
}

/**
 * Reads a stream as part of a consumer group. A failed event is retried with growing waits, by whichever
 * instance gets to it first, and moves to the dead-letter stream after the last attempt.
 * The defaults retry for about 20 minutes.
 */
export function startConsumer(config: ConsumerConfig): Worker {
  const {
    stream, group, handler,
    consumer = `${hostname()}-${process.pid}`,
    batchSize = 10, blockMs = 2000, retryBaseMs = 10_000, maxAttempts = 8, onGiveUp,
  } = config;
  const client = createBlockingClient();
  let stopping = false;
  let groupReady = false;
  let nextRetryAt = 0;

  // From the start of the stream, so events published before the first start are not lost
  const createGroup = async (): Promise<void> => {
    try {
      await client.xgroup("CREATE", stream, group, "0", "MKSTREAM");
    } catch (err) {
      if (!String(err).includes("BUSYGROUP")) throw err;
    }
    groupReady = true;
  };

  const deadLetter = async (id: string, fields: string[], attempts: number, reason: string, readable = true): Promise<void> => {
    console.error(`[shared-redis] ${stream}/${group}: giving up on ${id} after ${attempts} attempt(s): ${reason}`);
    const at = fields.indexOf("data");
    if (onGiveUp && readable) await onGiveUp(parseEvent(fields));
    await client
      .multi()
      .xadd(
        deadLetterStream(stream), "*",
        "data", at === -1 ? JSON.stringify(fields) : fields[at + 1],
        "group", group, "error", reason.slice(0, 1000), "attempts", attempts, "original_id", id
      )
      .xack(stream, group, id)
      .exec();
  };

  const handle = async (id: string, fields: string[], attempt: number): Promise<void> => {
    const only = fields.indexOf(REPLAY_FOR);
    if (only !== -1 && fields[only + 1] !== group) {
      await client.xack(stream, group, id);
      return;
    }
    let event: AppEvent;
    try {
      event = parseEvent(fields);
    } catch (err) {
      await deadLetter(id, fields, attempt, String(err), false);
      return;
    }
    try {
      await handler(event);
    } catch (err) {
      if (attempt >= maxAttempts) await deadLetter(id, fields, attempt, String(err));
      // Otherwise not acknowledged: it stays pending until its next retry
      else console.error(`[shared-redis] ${stream}/${group}: attempt ${attempt} of ${id} failed: ${String(err)}`);
      return;
    }
    await client.xack(stream, group, id);
  };

  const retryPending = async (): Promise<void> => {
    let from = "-";
    while (!stopping) {
      const page = (await client.xpending(stream, group, "IDLE", retryBaseMs, from, "+", 100)) as PendingEntry[];
      if (page.length === 0) return;
      for (const [id, , , deliveries] of page) {
        if (stopping) return;
        const wait = retryBaseMs * 2 ** (Math.min(deliveries, maxAttempts) - 1);
        // Claims only if it is still idle for that long, so two instances never both take it
        const [entry] = (await client.xclaim(stream, group, consumer, wait, id)) as Entry[];
        if (!entry?.[1]) continue;
        // A failed last attempt is dead-lettered at once, so this one ended with the process dying.
        // More deliveries than we ever make come from the version before the retries: it claimed failed events
        // again and again without handling them, so those get their first real attempt here.
        if (deliveries === maxAttempts) await deadLetter(id, entry[1], deliveries, "the process stopped while handling it");
        else await handle(id, entry[1], deliveries + 1);
      }
      from = `(${page[page.length - 1][0]}`;
    }
  };

  const loop = startLoop(`shared-redis ${stream}/${group}`, 1000, async () => {
    try {
      if (!groupReady) await createGroup();

      if (Date.now() >= nextRetryAt) {
        nextRetryAt = Date.now() + Math.min(retryBaseMs, 5000);
        await retryPending();
      }

      const results = (await client.xreadgroup(
        "GROUP", group, consumer, "COUNT", batchSize, "BLOCK", blockMs, "STREAMS", stream, ">"
      )) as Array<[string, Entry[]]> | null;
      for (const [id, fields] of results?.[0]?.[1] ?? []) {
        if (stopping) break; // the rest stays pending for another instance
        await handle(id, fields ?? [], 1);
      }
      return true;
    } catch (err) {
      if (String(err).includes("NOGROUP")) groupReady = false; // Redis lost its data
      throw err;
    }
  });

  return {
    async stop() {
      stopping = true;
      if (client.status !== "ready") client.disconnect(); // Redis is away: do not wait for it
      await loop.stop();
      if (client.status === "ready") {
        // Every new container has a new name, so leave none behind. Deleting one drops its unfinished events,
        // so one that still has any must stay.
        const unfinished = (await client.xpending(stream, group, "-", "+", 1, consumer)) as unknown[];
        if (unfinished.length === 0) await client.xgroup("DELCONSUMER", stream, group, consumer);
      }
      client.disconnect();
    },
  };
}
