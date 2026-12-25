import { randomUUID } from "node:crypto";
import type Redis from "ioredis";
import { SpanKind, traceHeaders, withSpan } from "@civicpulse/shared-middleware";
import type { AppEvent } from "@civicpulse/shared-types";
import { createRedisClient } from "./client";
import { HOUR_MS, type Database, type RawQueries } from "./database";
import { startLoop, type Worker } from "./worker";

const BATCH = 50;
/** Published rows and read stream entries are kept this long. */
const KEEP_DAYS = 7;

interface OutboxWriter {
  outbox: { create(args: { data: { key: string; eventType: string; payload: string } }): PromiseLike<unknown> };
}

export interface NewEvent {
  type: string;
  origin: string;
  /** Events with the same key are published in the order they were written */
  key: string;
  payload: object;
  timestamp?: Date;
}

/** Saves an event in the same transaction as the change it describes, so neither exists without the other. */
export async function enqueueEvent(tx: OutboxWriter, { type, origin, key, payload, timestamp }: NewEvent): Promise<void> {
  const event: AppEvent = {
    event_id: randomUUID(),
    event_type: type,
    timestamp: (timestamp ?? new Date()).toISOString(),
    service_origin: origin,
    payload: { ...payload },
    ...traceHeaders(), // stored with the row, so the trace goes on whichever process publishes it
  };
  await tx.outbox.create({ data: { key, eventType: type, payload: JSON.stringify(event) } });
}

/**
 * Publishes one batch and returns its size. Safe with any number of instances: rows are locked, and a row is
 * only taken when no earlier row with its key is still waiting, so order per key is kept.
 */
export function publishOutbox<Tx extends RawQueries>(db: Database<Tx>, stream: string): Promise<number> {
  const redis = createRedisClient();
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRawUnsafe<Array<{ id: string; payload: string; eventType: string; createdAt: Date }>>(
      `SELECT o.id, o.payload, o."eventType", o."createdAt" FROM "Outbox" o
       WHERE NOT o.published AND NOT EXISTS (
         SELECT 1 FROM "Outbox" earlier
         WHERE earlier.key = o.key AND NOT earlier.published AND earlier.seq < o.seq
       )
       ORDER BY o.seq LIMIT ${BATCH} FOR UPDATE OF o SKIP LOCKED`
    );
    if (rows.length === 0) return 0;

    const pipeline = redis.pipeline();
    for (const row of rows) pipeline.xadd(stream, "*", "data", row.payload);
    const failed = (await pipeline.exec())?.find(([err]) => err);
    if (failed) throw failed[0]; // rolls back; consumers ignore the ones that did get through
    // From saved to published, so a trace shows how long the event waited here
    await Promise.all(rows.map((row) => withSpan(`outbox ${row.eventType}`, {
      kind: SpanKind.PRODUCER,
      startTime: row.createdAt,
      traceparent: /"traceparent":"([^"]+)"/.exec(row.payload)?.[1],
      attributes: { "messaging.system": "redis", "messaging.destination.name": stream },
    }, async () => undefined)));

    await tx.$executeRawUnsafe(
      `UPDATE "Outbox" SET published = true, "publishedAt" = now() AT TIME ZONE 'utc' WHERE id = ANY($1)`,
      rows.map((row) => row.id)
    );
    return rows.length;
  });
}

const parseId = (id: string): [number, number] => {
  const [ms, seq] = id.split("-").map(Number);
  return [ms, seq || 0];
};
const earlier = (a: string, b: string): string => {
  const [aMs, aSeq] = parseId(a);
  const [bMs, bSeq] = parseId(b);
  return aMs < bMs || (aMs === bMs && aSeq < bSeq) ? a : b;
};

/** Drops old entries, but never one that a group has not read or not finished. */
export async function trimStream(redis: Redis, stream: string, keepMs = KEEP_DAYS * 24 * HOUR_MS): Promise<void> {
  if (!(await redis.exists(stream))) return;
  const groups = (await redis.xinfo("GROUPS", stream)) as Array<Array<string | number>>;
  if (groups.length === 0) return;

  let keepFrom = `${Date.now() - keepMs}-0`;
  for (const fields of groups) {
    const field = (name: string): string => String(fields[fields.indexOf(name) + 1]);
    const [pending, oldest] = (await redis.xpending(stream, field("name"))) as [number, string];
    keepFrom = earlier(keepFrom, pending > 0 ? oldest : field("last-delivered-id"));
  }
  await redis.xtrim(stream, "MINID", keepFrom);
}

/** Publishes the service's outbox to `stream`, and cleans up old rows and entries every hour. */
export function startOutbox<Tx extends RawQueries>(db: Database<Tx>, stream: string): Worker {
  const publisher = startLoop(`outbox ${stream}`, 500, async () => (await publishOutbox(db, stream)) > 0);
  const cleanup = startLoop(`outbox cleanup ${stream}`, HOUR_MS, async () => {
    await db.$executeRawUnsafe(
      `DELETE FROM "Outbox" WHERE published AND "publishedAt" < (now() AT TIME ZONE 'utc') - interval '${KEEP_DAYS} days'`
    );
    await trimStream(createRedisClient(), stream);
  });
  return { stop: async () => { await Promise.all([publisher.stop(), cleanup.stop()]); } };
}
