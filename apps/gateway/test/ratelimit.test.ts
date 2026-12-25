import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Redis from "ioredis";
import { bearer, startGateway } from "../../../test-support/gateway";

const redis = new Redis(process.env.REDIS_URL!);
let status = 401;
let gw: Awaited<ReturnType<typeof startGateway>>;
beforeEach(async () => { await redis.flushdb(); status = 401; gw = await startGateway(() => status, { TRUST_PROXY: "1" }); });
afterEach(() => gw.close());

const post = (path: string, ip: string, body: unknown = {}) =>
    gw.call("POST", `/api/v1/users/${path}`, { "x-forwarded-for": ip }, body);
const many = async (n: number, send: (i: number) => ReturnType<typeof post>) =>
    (await Promise.all(Array.from({ length: n }, (_, i) => send(i)))).filter((r) => r.status === 429).length;

describe("public routes (S-05)", () => {
    it.each([["login", 60], ["register", 20], ["refresh", 60]])("limits %s per IP to %i", async (path, limit) => {
        expect(await many(limit + 5, (i) => post(path, "10.0.0.1", { email: `u${i}@x.co` }))).toBe(5);
        const blocked = await post(path, "10.0.0.1");
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
        expect((await post(path, "10.0.0.2")).status).toBe(401);
    });

    it("limits guesses at one account from many IPs, in any letter case", async () => {
        expect(await many(15, (i) => post("login", `10.0.1.${i}`, { email: i % 2 ? "Me@x.co" : " me@x.co" }))).toBe(5);
        expect((await post("login", "10.0.2.1", { email: "someone-else@x.co" })).status).toBe(401);
    });

    it("forgets failed guesses after a successful login", async () => {
        await many(9, () => post("login", "10.0.0.1", { email: "me@x.co" }));
        status = 200;
        await post("login", "10.0.0.1", { email: "me@x.co" });
        await expect.poll(async () => (await redis.keys("*login-account*")).length).toBe(0);
    });

    it("does not store the email address in the key", async () => {
        await post("login", "10.0.0.1", { email: "me@x.co" });
        expect((await redis.keys("*")).join()).not.toContain("me@x.co");
    });
});

it("ignores a made-up X-Forwarded-For when no proxy is trusted", async () => {
    const direct = await startGateway(() => 401, { TRUST_PROXY: "0" });
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) =>
        direct.call("POST", "/api/v1/users/register", { "x-forwarded-for": `10.9.9.${i}` }, {})));
    expect(results.filter((r) => r.status === 429)).toHaveLength(5);
    await direct.close();
});

it("always gives a counter an expiry, even one left without it (R-05)", async () => {
    status = 200;
    await redis.set("ratelimit:stuck:60", 5000); // what a crash between INCR and EXPIRE left behind
    expect((await gw.call("GET", "/api/v1/complaints", bearer("stuck"))).status).toBe(429);
    expect(await redis.ttl("ratelimit:stuck:60")).toBeGreaterThan(0);
});
