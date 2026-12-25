import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderMetrics } from "@civicpulse/shared-middleware";
import type { AppEvent } from "@civicpulse/shared-types";
import { createRedisClient, deadLetterStream, replayDeadLetters, startConsumer, trimStream, type Worker } from "../src";

const redis = createRedisClient();
const workers: Worker[] = [];
let stream: string;
beforeEach(() => { stream = `test:${randomUUID()}`; });
afterEach(async () => { await Promise.all(workers.splice(0).map((w) => w.stop())); });

const event = (): AppEvent => ({ event_id: randomUUID(), event_type: "t", timestamp: new Date().toISOString(), service_origin: "test", payload: {} });
const publishEvent = (to: string, e: AppEvent) => redis.xadd(to, "*", "data", JSON.stringify(e));
const consume = (handler: (e: AppEvent) => Promise<void>, consumer = "c") =>
    workers.push(startConsumer({ stream, group: "g", consumer, handler, retryBaseMs: 50, maxAttempts: 3, blockMs: 100 }));
const pending = async () => ((await redis.xpending(stream, "g")) as [number])[0];

it("keeps consuming after idling for longer than the request timeout", async () => {
    const handler = vi.fn(async () => undefined);
    workers.push(startConsumer({ stream, group: "g", consumer: "c", handler, blockMs: 2000 }));
    await new Promise((r) => { setTimeout(r, 1500); });
    await publishEvent(stream, event());
    await expect.poll(() => handler.mock.calls.length, { timeout: 900 }).toBe(1);
});

it("retries a failed event until it works (D-01)", async () => {
    const handler = vi.fn(async () => { if (handler.mock.calls.length < 2) throw new Error("once"); });
    consume(handler);
    await publishEvent(stream, event());
    await expect.poll(() => handler.mock.calls.length, { timeout: 3000 }).toBe(2);
    await expect.poll(pending).toBe(0);
});

it("moves an event to the dead-letter stream after the last attempt, and can replay it (D-01)", async () => {
    let broken = true;
    const handler = vi.fn(async () => { if (broken) throw new Error("always"); });
    consume(handler);
    const e = event();
    await publishEvent(stream, e);
    await expect.poll(() => redis.xlen(deadLetterStream(stream)), { timeout: 3000 }).toBe(1);
    expect(handler).toHaveBeenCalledTimes(3);
    expect(await pending()).toBe(0);
    const [[, fields]] = await redis.xrange(deadLetterStream(stream), "-", "+");
    expect(fields.join(" ")).toContain("always");
    expect(fields.join(" ")).toContain(e.event_id);

    broken = false;
    expect(await replayDeadLetters(stream)).toBe(1);
    await expect.poll(() => handler.mock.calls.length).toBe(4);
    expect(await redis.xlen(deadLetterStream(stream))).toBe(0);
});

it("does not hold up other events while one is failing", async () => {
    const bad = event();
    const good = event();
    const done: string[] = [];
    consume(async (e) => { if (e.event_id === bad.event_id) throw new Error("bad"); done.push(e.event_id); });
    await publishEvent(stream, bad);
    await publishEvent(stream, good);
    await expect.poll(() => done).toEqual([good.event_id]);
});

it("dead-letters an event whose handler keeps killing the process", async () => {
    const handler = vi.fn(async () => undefined);
    await redis.xgroup("CREATE", stream, "g", "0", "MKSTREAM");
    await publishEvent(stream, event());
    await redis.xreadgroup("GROUP", "g", "crashed", "COUNT", 1, "STREAMS", stream, ">");
    const [[id]] = (await redis.xpending(stream, "g", "-", "+", 1)) as [[string]];
    await redis.xclaim(stream, "g", "crashed", 0, id, "RETRYCOUNT", 3);
    consume(handler);
    await expect.poll(() => redis.xlen(deadLetterStream(stream)), { timeout: 3000 }).toBe(1);
    expect(handler).not.toHaveBeenCalled();
});

it("dead-letters malformed messages (D-24)", async () => {
    const handler = vi.fn(async () => undefined);
    await redis.xadd(stream, "*", "data", "{not json");
    await redis.xadd(stream, "*", "other", "field");
    await redis.xadd(stream, "*", "data", "{}");
    consume(handler);
    await expect.poll(() => redis.xlen(deadLetterStream(stream))).toBe(3);
    expect(await pending()).toBe(0);
    expect(handler).not.toHaveBeenCalled();
});

it("receives events published before the group existed (D-02)", async () => {
    const handler = vi.fn(async () => undefined);
    await publishEvent(stream, event());
    consume(handler);
    await expect.poll(() => handler.mock.calls.length).toBe(1);
});

it("recreates the group after Redis lost its data (D-09)", async () => {
    const handler = vi.fn(async () => undefined);
    consume(handler);
    await publishEvent(stream, event());
    await expect.poll(() => handler.mock.calls.length).toBe(1);
    await redis.del(stream);
    await publishEvent(stream, event());
    await expect.poll(() => handler.mock.calls.length, { timeout: 4000 }).toBe(2);
});

it("lets the event in progress finish when stopped, and starts no other", async () => {
    const seen: string[] = [];
    let finished = 0;
    consume(async (e) => { seen.push(e.event_id); await new Promise((r) => { setTimeout(r, 200); }); finished += 1; });
    await Promise.all([1, 2, 3].map(() => publishEvent(stream, event())));
    await expect.poll(() => seen.length).toBe(1);
    await workers.pop()!.stop();
    expect([seen.length, finished]).toEqual([1, 1]);
    expect(await pending()).toBeGreaterThan(0); // left for another instance
});

it("trims read entries, but never unread or unfinished ones", async () => {
    const add = () => redis.xadd(stream, "*", "data", "{}") as Promise<string>;
    const [, second, third] = [await add(), await add(), await add()];
    await redis.xgroup("CREATE", stream, "slow", "0");
    await redis.xgroup("CREATE", stream, "fast", second);
    const ids = async () => (await redis.xrange(stream, "-", "+")).map(([id]) => id);

    await trimStream(redis, stream, 0);
    expect(await ids()).toHaveLength(3); // slow has read nothing

    await redis.xreadgroup("GROUP", "slow", "c", "COUNT", 2, "STREAMS", stream, ">");
    await redis.xack(stream, "slow", (await ids())[0]);
    await trimStream(redis, stream, 0);
    expect(await ids()).toEqual([second, third]); // second is read but not finished
});

it("still tries an event that the previous version claimed many times without handling it", async () => {
    const handler = vi.fn(async () => undefined);
    await redis.xgroup("CREATE", stream, "g", "0", "MKSTREAM");
    await publishEvent(stream, event());
    await redis.xreadgroup("GROUP", "g", "old", "COUNT", 1, "STREAMS", stream, ">");
    const [[id]] = (await redis.xpending(stream, "g", "-", "+", 1)) as [[string]];
    await redis.xclaim(stream, "g", "old", 0, id, "RETRYCOUNT", 50);
    consume(handler);
    await expect.poll(() => handler.mock.calls.length, { timeout: 3000 }).toBe(1);
    expect(await redis.xlen(deadLetterStream(stream))).toBe(0);
});

it("replays a dead letter only to the group that failed", async () => {
    let broken = true;
    const failing = vi.fn(async () => { if (broken) throw new Error("always"); });
    const fine = vi.fn(async () => undefined);
    consume(failing);
    workers.push(startConsumer({ stream, group: "other", consumer: "c", handler: fine, blockMs: 100 }));
    await publishEvent(stream, event());
    await expect.poll(() => redis.xlen(deadLetterStream(stream)), { timeout: 3000 }).toBe(1);
    broken = false;
    await replayDeadLetters(stream);
    await expect.poll(() => failing.mock.calls.length).toBe(4);
    await expect.poll(async () => ((await redis.xpending(stream, "other")) as [number])[0]).toBe(0);
    expect(fine).toHaveBeenCalledTimes(1);
});

it("measures lag, attempts and dead letters, and keeps the dead-letter total after a replay", async () => {
    const metric = async (name: string, labels = "") =>
        Number(new RegExp(`^${name}\\{stream="${stream}"${labels}\\} (.*)$`, "m").exec(await renderMetrics())?.[1] ?? NaN);
    const attempts = (outcome: string) => metric("event_handler_duration_seconds_count", `,group="g",outcome="${outcome}"`);
    let broken = true;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await redis.xgroup("CREATE", stream, "g", "0", "MKSTREAM");
    workers.push(startConsumer({
        stream, group: "g", consumer: "c", batchSize: 1, retryBaseMs: 50, maxAttempts: 3, blockMs: 100,
        handler: async () => { await held; if (broken) throw new Error("always"); },
    }));
    expect(await metric("event_dead_letters_added")).toBe(0);
    for (let i = 0; i < 3; i += 1) await publishEvent(stream, event());
    await expect.poll(() => metric("event_consumer_lag", ',group="g"')).toBe(2);
    expect(await metric("event_pending", ',group="g"')).toBe(1);

    release();
    await expect.poll(() => metric("event_dead_letters"), { timeout: 5000 }).toBe(3);
    expect(await metric("event_dead_letters_added")).toBe(3);
    expect(await attempts("retry")).toBe(6);
    expect(await attempts("dead")).toBe(3);

    broken = false;
    await replayDeadLetters(stream);
    await expect.poll(() => attempts("success")).toBe(3);
    expect(await metric("event_dead_letters")).toBe(0);
    expect(await metric("event_dead_letters_added")).toBe(3);
    expect(await metric("event_consumer_lag", ',group="g"')).toBe(0);
});

it("handles events with a trace, with a broken one and with none", async () => {
    const seen: Array<string | undefined> = [];
    consume(async () => { seen.push("handled"); });
    await publishEvent(stream, { ...event(), traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01` });
    await publishEvent(stream, { ...event(), traceparent: "broken" });
    await publishEvent(stream, event());
    await expect.poll(() => seen).toHaveLength(3);
});
