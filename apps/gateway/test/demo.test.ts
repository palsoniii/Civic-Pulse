import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import Redis from "ioredis";
import { bearer, startGateway } from "../../../test-support/gateway";

const redis = new Redis(process.env.REDIS_URL!);
let gw: Awaited<ReturnType<typeof startGateway>>;
let status = 200;
beforeAll(async () => { gw = await startGateway(() => status, { TRUST_PROXY: "1", DEMO_MODE: "true" }); });
beforeEach(async () => { await redis.flushdb(); status = 200; gw.seen.length = 0; });
afterAll(async () => { process.env.DEMO_MODE = "false"; await gw.close(); });

const call = (method: string, path: string, ip: string, body?: unknown) =>
    gw.call(method, `/api/v1/${path}`, { "x-forwarded-for": ip, ...bearer("shared") }, body);
const blocked = async (n: number, send: (i: number) => ReturnType<typeof call>) =>
    (await Promise.all(Array.from({ length: n }, (_, i) => send(i)))).filter((r) => r.status === 429).length;

it("has registration closed and leaves the shared accounts as they are", async () => {
    for (const path of ["users/register", "users/register/", "Users/REGISTER"]) {
        expect((await call("POST", path, "10.0.0.1", { email: "stranger@x.co" })).status).toBe(403);
    }
    expect((await call("PATCH", "users/shared/profile", "10.0.0.1", { phone: "1" })).status).toBe(403);
    expect(gw.seen).toHaveLength(0);
});

it("does not let one visitor lock a demo account for the others", async () => {
    status = 401;
    expect(await blocked(15, () => call("POST", "users/login", "10.0.0.1", { email: "demo@x.co" }))).toBe(5);
    expect((await call("POST", "users/login", "10.0.0.2", { email: "demo@x.co" })).status).toBe(401);
});

it("counts requests per visitor and not for everyone with the account", async () => {
    expect(await blocked(105, () => call("GET", "complaints", "10.0.0.1"))).toBe(5);
    expect((await call("GET", "complaints", "10.0.0.2")).status).toBe(200);
});

it("limits complaints and photos per visitor, and photos in total", async () => {
    expect(await blocked(25, () => call("POST", "complaints", "10.0.0.1", {}))).toBe(5);
    expect(await blocked(25, () => call("POST", "media/uploads", "10.0.0.1", {}))).toBe(5);
    expect((await call("POST", "media/uploads", "10.0.0.2", {})).status).toBe(200);
    // 21 so far. 300 in all, from any number of visitors
    expect(await blocked(289, (i) => call("POST", "media/uploads", `10.0.1.${i % 250}`, {}))).toBe(10);
});
