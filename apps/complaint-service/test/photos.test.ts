import { randomUUID } from "node:crypto";
import express from "express";
import { afterAll, beforeAll, expect, it } from "vitest";
import { requireService } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { env } from "../src/config/env";
import { startWorkers } from "../src/workers";

const owner = { id: randomUUID(), role: "CITIZEN" };
const url = "/api/v1/complaints";
const redis = createRedisClient();
let api: Awaited<ReturnType<typeof serve>>;
let media: Awaited<ReturnType<typeof serve>>;
let workers: ReturnType<typeof startWorkers>;
beforeAll(async () => {
    const app = express();
    app.post("/api/v1/media/links", express.json(), requireService("complaint-service"), (req, res) => {
        res.json({ links: Object.fromEntries((req.body.keys as string[]).map((key) => [key, `http://storage.test/${key}?signed`])) });
    });
    media = await serve(app);
    env.MEDIA_SERVICE_URL = media.base;
    api = await serve(buildApp());
    workers = startWorkers();
});
afterAll(async () => {
    await Promise.all(workers.map((worker) => worker.stop()));
    await api.close();
    await media.close();
});

const create = async (): Promise<string> =>
    (await api.call("POST", url, as(owner), { category: "GARBAGE", description: "Rubbish that is long enough", lat: 1, lng: 1 })).body.id;
const get = async (id: string) => (await api.call("GET", `${url}/${id}`, as(owner))).body;

it("shows a new photo at once, although the complaint was cached without it", async () => {
    const id = await create();
    expect((await get(id)).mediaRefs).toEqual([]);
    const mediaId = randomUUID();
    await redis.xadd("media:events", "*", "data", JSON.stringify({
        event_id: randomUUID(), event_type: "media.uploaded", timestamp: new Date().toISOString(), service_origin: "media-service",
        payload: { media_id: mediaId, complaint_id: id, url: `photos/${mediaId}.webp`, thumbnail_url: `photos/${mediaId}-small.webp` },
    }));
    // Far below the 60 seconds a cached complaint lives
    await expect.poll(async () => (await get(id)).mediaRefs, { timeout: 5000 }).toMatchObject([{
        mediaUrl: `http://storage.test/photos/${mediaId}.webp?signed`,
        thumbnailUrl: `http://storage.test/photos/${mediaId}-small.webp?signed`,
    }]);

    env.MEDIA_SERVICE_URL = "http://127.0.0.1:1";
    expect(await get(id)).toMatchObject({ id, mediaRefs: [] }); // still readable, without photos
    env.MEDIA_SERVICE_URL = media.base;
});

it("tells only media-service who filed a complaint", async () => {
    const id = await create();
    expect((await api.call("GET", `${url}/${id}/owner`, as(owner))).status).toBe(403);
    expect((await api.call("GET", `${url}/${id}/owner`, as(owner, "media-service"))).body).toEqual({ reporterId: owner.id });
    expect((await api.call("GET", `${url}/${randomUUID()}/owner`, as(owner, "media-service"))).status).toBe(404);
    expect((await api.call("GET", `${url}/${id}`, as(owner, "media-service"))).status).toBe(403);
});
