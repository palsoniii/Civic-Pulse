import { randomUUID } from "node:crypto";
import express from "express";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createRedisClient, deadLetterStream, processOnce, startEventHandler } from "@civicpulse/shared-redis";
import type { AppEvent } from "@civicpulse/shared-types";
import { requireService, signServiceToken } from "@civicpulse/shared-middleware";
import { as, serve } from "../../../test-support/http";
import { hugePixels, phonePhoto, postForm } from "../../../test-support/photos";
import { buildApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/prisma/client";
import { originalKey, photoKey, photoLinks, prepareBucket, readOriginal, remove, thumbnailKey } from "../src/services/storage";
import { cleanUp, markFailed, processUpload } from "../src/services/upload.service";

const owner = { id: randomUUID(), role: "CITIZEN" };
const stranger = { id: randomUUID(), role: "CITIZEN" };
const admin = { id: randomUUID(), role: "ADMIN" };
const url = "/api/v1/media";
let api: Awaited<ReturnType<typeof serve>>;
let complaints: Awaited<ReturnType<typeof serve>>;
let complaintId: string;

beforeAll(async () => {
    const app = express();
    const known = new Set<string>();
    app.post("/known/:id", (req, res) => { known.add(req.params.id); res.end(); });
    app.get("/api/v1/complaints/:id/owner", requireService("media-service"), (req, res) => {
        if (known.has(req.params.id)) res.json({ reporterId: owner.id });
        else res.status(404).json({});
    });
    complaints = await serve(app);
    env.COMPLAINT_SERVICE_URL = complaints.base;
    api = await serve(buildApp());
    await prepareBucket(["http://web.test"]);
    await prepareBucket(["http://web.test"]); // safe to run again
});
afterAll(async () => { await api.close(); await complaints.close(); });
beforeEach(async () => {
    complaintId = randomUUID();
    await complaints.call("POST", `/known/${complaintId}`);
});

const start = (user = owner, body: object = {}) =>
    api.call("POST", `${url}/uploads`, as(user), { complaintId, contentType: "image/jpeg", size: 1000, ...body });
const confirm = (id: string, user = owner) => api.call("POST", `${url}/uploads/${id}/confirm`, as(user));
const events = async (id: string, eventType: string): Promise<AppEvent[]> =>
    (await prisma.outbox.findMany({ where: { eventType, payload: { contains: id } } })).map((row) => JSON.parse(row.payload));
const handle = (event: AppEvent) => processOnce(prisma, "media-process-group", event, processUpload);
const state = (id: string) => prisma.upload.findUniqueOrThrow({ where: { id } });
const fetchKey = async (key: string) => fetch((await photoLinks([key]))[key]);

async function upload(file: Uint8Array): Promise<string> {
    const { body } = await start();
    expect(await postForm(body, file)).toBeLessThan(300);
    expect((await confirm(body.id)).status).toBe(202);
    return body.id;
}
async function process(file: Uint8Array): Promise<string> {
    const id = await upload(file);
    await handle((await events(id, "media.confirmed"))[0]);
    return id;
}

it("turns a phone photo into an upright one without any metadata", async () => {
    const file = await phonePhoto();
    const before = await sharp(file).metadata();
    expect(before.exif?.toString("latin1")).toContain("SecretCam");
    expect(before.orientation).toBe(6);

    const id = await process(file);
    expect(await state(id)).toMatchObject({ status: "READY", error: null });
    for (const [key, height] of [[photoKey(id), 1600], [thumbnailKey(id), 480]] as const) {
        const res = await fetchKey(key);
        expect(res.headers.get("content-type")).toBe("image/webp");
        const saved = Buffer.from(await res.arrayBuffer());
        expect(await sharp(saved).metadata()).toMatchObject({ format: "webp", width: height / 2, height });
        const { exif, xmp, iptc, icc, orientation } = await sharp(saved).metadata();
        expect([exif, xmp, iptc, icc, orientation]).toEqual([undefined, undefined, undefined, undefined, undefined]);
        for (const secret of ["SecretCam", "Exif", "EXIF", "GPS"]) expect(saved.includes(secret)).toBe(false);
    }
    // Read by the complaint-service version that is live now
    expect(await events(id, "media.uploaded")).toMatchObject([
        { payload: { media_id: id, complaint_id: complaintId, url: photoKey(id), thumbnail_url: thumbnailKey(id) } },
    ]);
});

it("lets only the owner upload, confirm and see the state", async () => {
    for (const user of [stranger, admin]) {
        expect((await start(user, { ownerId: owner.id })).status).toBe(403);
    }
    const { body } = await start();
    expect((await confirm(body.id, stranger)).status).toBe(404);
    expect((await state(body.id)).status).toBe("PENDING");
    await confirm(body.id);
    const list = (user: typeof owner) => api.call("GET", `${url}/uploads?complaintId=${complaintId}`, as(user));
    expect((await list(owner)).body).toEqual([{ id: body.id, status: "PROCESSING", error: null }]);
    expect((await list(stranger)).body).toEqual([]);
});

it("refuses a request without a user, instead of matching everyone's uploads", async () => {
    const { body } = await start();
    const headers = { "x-internal-service": signServiceToken("gateway") };
    expect((await api.call("POST", `${url}/uploads/${body.id}/confirm`, headers)).status).toBe(400);
    expect((await api.call("GET", `${url}/uploads?complaintId=${complaintId}`, headers)).status).toBe(400);
});

it("answers 404 for an unknown complaint, and 503 when complaint-service is away", async () => {
    expect((await start(owner, { complaintId: randomUUID() })).status).toBe(404);
    env.COMPLAINT_SERVICE_URL = "http://127.0.0.1:1";
    expect((await start()).status).toBe(503);
    env.COMPLAINT_SERVICE_URL = complaints.base;
});

it("refuses a wrong type or size in the API", async () => {
    for (const bad of [{ contentType: "image/gif" }, { contentType: "text/html" }, { size: 10 * 1024 * 1024 + 1 }, { size: 0 }]) {
        expect((await start(owner, bad)).status).toBe(400);
    }
});

it("refuses a wrong size, type or name at storage", async () => {
    const { body } = await start();
    expect(await postForm(body, Buffer.alloc(10 * 1024 * 1024 + 1))).toBe(400);
    expect(await postForm({ ...body, fields: { ...body.fields, "Content-Type": "text/html" } }, Buffer.from("x"))).toBe(403);
    expect(await postForm({ ...body, fields: { ...body.fields, key: photoKey(body.id) } }, Buffer.from("x"))).toBe(403);
    expect(await readOriginal(body.id)).toBeNull();
    expect(await postForm(body, Buffer.alloc(10 * 1024 * 1024))).toBeLessThan(300);
});

it("accepts five photos per complaint, also when ten are asked for at once", async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, () => start()));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(5);
    expect(answers.filter((r) => r.status === 409 && r.body.code === "TOO_MANY_PHOTOS")).toHaveLength(5);
    await prisma.upload.update({ where: { id: answers.find((r) => r.status === 201)!.body.id }, data: { status: "FAILED" } });
    expect((await start()).status).toBe(201); // a failed one does not count
});

it("fails files that are no photo, at once and with a reason", async () => {
    const photo = await phonePhoto();
    const files: Array<[name: string, file: Uint8Array, reason: string]> = [
        ["a page with a photo's name", Buffer.from("<html><script>alert(1)</script></html>"), "not a readable"],
        ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), "not a readable"],
        ["a GIF", await sharp(photo).gif().toBuffer(), "not a readable"],
        ["a cut-off JPEG", photo.subarray(0, photo.length / 2), "not a readable"],
        ["too many pixels", await hugePixels(), "too many pixels"],
    ];
    for (const [name, file, reason] of files) {
        const id = await process(file);
        expect(await state(id), name).toMatchObject({ status: "FAILED", error: expect.stringContaining(reason) });
        expect(await events(id, "media.uploaded"), name).toEqual([]);
        await prisma.upload.deleteMany({ where: { complaintId } });
    }
    const { body } = await start();
    await confirm(body.id);
    await handle((await events(body.id, "media.confirmed"))[0]);
    expect(await state(body.id)).toMatchObject({ status: "FAILED", error: "The photo was not uploaded" });
}, 30_000);

it("makes one photo when it is confirmed and handled more than once", async () => {
    const { body } = await start();
    await postForm(body, await phonePhoto());
    const answers = await Promise.all([confirm(body.id), confirm(body.id), confirm(body.id)]);
    expect(answers.map((r) => r.status)).toEqual([202, 202, 202]);
    const confirmed = await events(body.id, "media.confirmed");
    expect(confirmed).toHaveLength(1);
    await Promise.all([handle(confirmed[0]), handle(confirmed[0])]);
    expect((await confirm(body.id)).body.status).toBe("READY");
    expect(await events(body.id, "media.confirmed")).toHaveLength(1);
    expect(await events(body.id, "media.uploaded")).toHaveLength(1);
});

it("marks a photo as failed after the last retry, and keeps the event", async () => {
    const id = await upload(await phonePhoto());
    const stream = `test:${randomUUID()}`;
    const redis = createRedisClient();
    const worker = startEventHandler({
        db: prisma, stream, group: "g", retryBaseMs: 20, maxAttempts: 2, blockMs: 50,
        effect: async () => { throw new Error("storage is down"); }, onGiveUp: markFailed,
    });
    await redis.xadd(stream, "*", "data", JSON.stringify((await events(id, "media.confirmed"))[0]));
    await expect.poll(async () => (await state(id)).status, { timeout: 5000 }).toBe("FAILED");
    await expect.poll(() => redis.xlen(deadLetterStream(stream))).toBe(1);
    await worker.stop();

    await handle((await events(id, "media.confirmed"))[0]); // replayed too late: nothing happens
    expect((await state(id)).status).toBe("FAILED");
    expect((await fetchKey(photoKey(id))).status).toBe(404);
});

it("removes originals and unconfirmed uploads after a while, but not the photos", async () => {
    const file = await phonePhoto();
    const ready = await process(file);
    const { body: abandoned } = await start();
    await postForm(abandoned, file);
    const { body: recent } = await start();
    await postForm(recent, file);
    await cleanUp();
    expect(await readOriginal(ready)).not.toBeNull();

    await prisma.upload.updateMany({ where: { id: { in: [ready, abandoned.id] } }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    expect((await confirm(abandoned.id)).status).toBe(410);
    await cleanUp();
    expect(await readOriginal(ready)).toBeNull();
    expect((await fetchKey(photoKey(ready))).status).toBe(200);
    expect(await readOriginal(abandoned.id)).toBeNull();
    expect(await prisma.upload.findUnique({ where: { id: abandoned.id } })).toBeNull();
    expect(await readOriginal(recent.id)).not.toBeNull();
    await remove(originalKey(recent.id));
});

it("gives links only to complaint-service, only for finished photos, and only for a while", async () => {
    const id = await process(await phonePhoto());
    const keys = [photoKey(id), originalKey(id), `photos/../originals/${id}`, "x"];
    const ask = (caller: "gateway" | "complaint-service") =>
        api.call("POST", `${url}/links`, { "x-internal-service": signServiceToken(caller) }, { keys });
    expect((await ask("gateway")).status).toBe(403);
    const { links } = (await ask("complaint-service")).body;
    expect(Object.keys(links)).toEqual([photoKey(id)]);
    const link = new URL(links[photoKey(id)]);
    expect(link.origin).toBe(env.S3_PUBLIC_URL);
    expect(Number(link.searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(900);
    expect((await fetch(link)).status).toBe(200);
    expect((await fetch(link.origin + link.pathname)).status).toBe(403); // the bucket is private
});

it("lets only the web app's address read answers from storage", async () => {
    const preflight = async (origin: string) =>
        (await fetch(`${env.S3_PUBLIC_URL}/${env.S3_BUCKET}`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } }))
            .headers.get("access-control-allow-origin");
    expect(await preflight("http://web.test")).toBe("http://web.test");
    expect(await preflight("http://evil.test")).toBeNull();
});
