import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { createRedisClient, enqueueEvent, processOnce, publishOutbox } from "@civicpulse/shared-redis";
import type { AppEvent } from "@civicpulse/shared-types";
import { prisma } from "../src/prisma/client";

const redis = createRedisClient();
let stream: string;
beforeEach(async () => { stream = `test:${randomUUID()}`; await prisma.outbox.deleteMany(); });

const enqueue = (key: string, n: number) => enqueueEvent(prisma, { type: "t", origin: "test", key, payload: { key, n } });
const published = async () =>
    (await redis.xrange(stream, "-", "+")).map(([, fields]) => (JSON.parse(fields[1]) as AppEvent).payload as { key: string; n: number });
const drain = async () => { while ((await publishOutbox(prisma, stream)) > 0); };

it("publishes every event once and in order per key, with several instances at once (D-05)", async () => {
    const keys = ["a", "b", "c", "d"];
    for (let n = 0; n < 15; n += 1) await Promise.all(keys.map((key) => enqueue(key, n)));
    // An empty answer can mean "locked by another instance", so each keeps polling like the real loop does
    const instance = async () => { while (await prisma.outbox.count({ where: { published: false } })) await publishOutbox(prisma, stream); };
    await Promise.all([instance(), instance(), instance()]);

    const events = await published();
    expect(events).toHaveLength(60);
    for (const key of keys) expect(events.filter((e) => e.key === key).map((e) => e.n)).toEqual([...Array(15).keys()]);
});

it("keeps events when Redis refuses them, and publishes them later", async () => {
    await enqueue("a", 1);
    await redis.set(stream, "not a stream");
    await expect(publishOutbox(prisma, stream)).rejects.toThrow("WRONGTYPE");
    await redis.del(stream);
    await drain();
    expect(await published()).toHaveLength(1);
});

it("orders events written by the previous version, which does not know the key column", async () => {
    const complaint = await prisma.complaint.create({ data: { reporterId: "r", category: "OTHER", description: "x", lat: 1, lng: 1 } });
    const insert = (n: number) => prisma.$executeRaw`
        INSERT INTO "Outbox" (id, "complaintId", "eventType", payload, published)
        VALUES (${randomUUID()}, ${complaint.id}, 't', ${JSON.stringify({ payload: { key: complaint.id, n } })}, false)`;
    await insert(1);
    await insert(2);
    await enqueue(complaint.id, 3);
    await drain();
    expect((await published()).map((e) => e.n)).toEqual([1, 2, 3]);
});

const event = (): AppEvent => ({ event_id: randomUUID(), event_type: "t", timestamp: "", service_origin: "", payload: {} });

it("applies an event once when two instances handle it at the same moment (D-03)", async () => {
    const effect = vi.fn(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    const e = event();
    await Promise.all([processOnce(prisma, "g", e, effect), processOnce(prisma, "g", e, effect)]);
    expect(effect).toHaveBeenCalledTimes(1);
    await processOnce(prisma, "other", e, effect); // each group handles it for itself
    expect(effect).toHaveBeenCalledTimes(2);
});

it("does not mark an event whose effect failed", async () => {
    const e = event();
    await expect(processOnce(prisma, "g", e, async () => { throw new Error("no"); })).rejects.toThrow("no");
    const effect = vi.fn(async () => undefined);
    await processOnce(prisma, "g", e, effect);
    expect(effect).toHaveBeenCalledOnce();
});
