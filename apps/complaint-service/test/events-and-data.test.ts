import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { prisma } from "../src/prisma/client";

const owner = { id: randomUUID(), role: "CITIZEN" };
const admin = { id: randomUUID(), role: "ADMIN" };
const url = "/api/v1/complaints";

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());

const create = async (): Promise<string> =>
    (await api.call("POST", url, as(owner), { category: "GARBAGE", description: "Rubbish that is long enough", lat: 1, lng: 1 })).body.id;
const list = (query = "") => api.call("GET", `${url}${query}`, as(admin));
const setStatus = (id: string, status: string) => api.call("PATCH", `${url}/${id}/status`, as(admin), { status });

describe("status changes", () => {
    it("lets only one of two parallel changes win (D-06)", async () => {
        const id = await create();
        const results = await Promise.all([setStatus(id, "IN_PROGRESS"), setStatus(id, "REJECTED")]);
        const winner = results.find((r) => r.status === 200);
        expect(results.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
        expect(winner).toBeDefined();
        const { body } = await api.call("GET", `${url}/${id}`, as(admin));
        expect(body.status).toBe(winner!.body.status);
        expect(body.history).toHaveLength(1);
        expect(await prisma.outbox.count({ where: { eventType: "complaint.status_changed", payload: { contains: id } } })).toBe(1);
    });

    it("answers with the history including this change (D-13)", async () => {
        const { body } = await setStatus(await create(), "IN_PROGRESS");
        expect(body.history).toMatchObject([{ fromStatus: "OPEN", toStatus: "IN_PROGRESS" }]);
    });

    it("gives every change a later time than the one before, so readers can order them", async () => {
        const id = await create();
        const ahead = new Date(Date.now() + 60_000); // written by an instance whose clock runs ahead
        await prisma.complaint.update({ where: { id }, data: { updatedAt: ahead } });
        const { body } = await setStatus(id, "IN_PROGRESS");
        expect(new Date(body.updatedAt).getTime()).toBeGreaterThan(ahead.getTime());
    });
});

describe("the address of a complaint", () => {
    const file = (address?: string) => api.call("POST", url, as(owner), {
        category: "GARBAGE", description: "Rubbish that is long enough", lat: 1, lng: 1, address,
    });

    it("is kept for everyone to read, and may be missing", async () => {
        const { body: { id } } = await file("  MG Road, Mumbai ");
        expect((await api.call("GET", `${url}/${id}`, as(admin))).body.address).toBe("MG Road, Mumbai");
        expect((await file()).body.address).toBeNull();
    });

    it("cannot be empty or endless", async () => {
        expect((await file(" ")).status).toBe(400);
        expect((await file("x".repeat(301))).status).toBe(400);
    });
});

describe("lists", () => {
    it("caches each limit on its own (D-11)", async () => {
        await create();
        await create();
        expect((await list("?limit=1")).body.data).toHaveLength(1);
        expect((await list("?limit=2")).body.data).toHaveLength(2);
    });

    it("shows a new complaint and a new status at once (D-12)", async () => {
        await list();
        const id = await create();
        const find = async () => (await list()).body.data.find((c: { id: string }) => c.id === id);
        expect(await find()).toMatchObject({ status: "OPEN" });
        await setStatus(id, "IN_PROGRESS");
        expect(await find()).toMatchObject({ status: "IN_PROGRESS" });
    });

    it("pages by cursor without repeating or skipping rows", async () => {
        const at = new Date();
        const ids = Array.from({ length: 5 }, () => randomUUID());
        await prisma.complaint.createMany({
            data: ids.map((id) => ({ id, reporterId: owner.id, category: "OTHER" as const, description: "x", lat: 1, lng: 1, createdAt: at })),
        });
        const seen: string[] = [];
        for (let cursor = ""; ;) {
            const { data } = (await list(`?category=OTHER&limit=2${cursor && `&cursor=${cursor}`}`)).body;
            if (data.length === 0) break;
            seen.push(...data.map((c: { id: string }) => c.id));
            cursor = seen[seen.length - 1];
        }
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).toEqual(expect.arrayContaining(ids));
    });
});

describe("invalid input is a 400 (D-14)", () => {
    it.each(["?status=BANANA", "?category=BANANA", "?limit=-2&page=7", "?limit=0", "?limit=101", "?page=x", "?page=1.5", "?page=999999999999", "?status=OPEN&status=CLOSED", "?cursor=x"])(
        "GET %s", async (query) => { expect((await list(query)).status).toBe(400); });

    it.each([["GET", "/not-a-uuid"], ["GET", "/not-a-uuid/history"], ["PATCH", "/not-a-uuid/status"], ["GET", "/my?limit=-1"]])(
        "%s %s", async (method, path) => {
            expect((await api.call(method, url + path, as(admin), method === "PATCH" ? { status: "OPEN" } : undefined)).status).toBe(400);
        });

    it("malformed and oversized JSON (D-19)", async () => {
        const post = (body: string) => fetch(api.base + url, { method: "POST", headers: { ...as(owner), "content-type": "application/json" }, body });
        expect((await post("{oops")).status).toBe(400);
        expect((await post(JSON.stringify({ description: "x".repeat(200_000) }))).status).toBe(413);
    });
});

it("skips no row when the cursor row no longer matches the filter", async () => {
    const [first, second] = [await create(), await create()];
    await setStatus(second, "IN_PROGRESS");
    const { body } = await list(`?status=OPEN&limit=1&cursor=${second}`);
    expect(body.data.map((c: { id: string }) => c.id)).toEqual([first]);
});
