import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signServiceToken } from "@civicpulse/shared-middleware";
import { serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { prisma } from "../src/prisma/client";

const password = "correct-horse-battery";
let api: Awaited<ReturnType<typeof serve>>;
let email: string;

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    api.call("POST", `/api/v1/users/${path}`, { "x-internal-service": signServiceToken("gateway"), ...headers }, body);
const cookieOf = (res: { headers: Headers }) => res.headers.get("set-cookie")!.split(";")[0];
const refresh = (cookie: string) => post("refresh", undefined, { cookie });
const login = async () => cookieOf(await post("login", { email, password }));
const age = (ms: number) => prisma.refreshToken.updateMany({ where: { revoked: true }, data: { revokedAt: new Date(Date.now() - ms) } });

beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());
beforeEach(async () => {
    email = `${randomUUID()}@test.local`;
    expect((await post("register", { email, password })).status).toBe(201);
});

describe("refresh tokens (S-03, S-04)", () => {
    it("answers a junk cookie quickly however many sessions exist", async () => {
        const user = await prisma.user.findUniqueOrThrow({ where: { email } });
        const slowHash = await bcrypt.hash("someone-else", 10);
        await prisma.refreshToken.createMany({
            data: Array.from({ length: 60 }, (_, i) => ({
                tokenHash: `${slowHash}${i}`, userId: user.id, family: randomUUID(), expiresAt: new Date(Date.now() + 60_000),
            })),
        });
        const start = Date.now();
        expect((await refresh("refreshToken=junk")).status).toBe(401);
        expect(Date.now() - start).toBeLessThan(500);
    });

    it("never stores the token itself, and returns the user so a page load can restore the session", async () => {
        const cookie = await login();
        const token = cookie.split("=")[1];
        expect(await prisma.refreshToken.count({ where: { tokenHash: token } })).toBe(0);
        const res = await refresh(cookie);
        expect(res.status).toBe(200);
        expect(res.body.user).toMatchObject({ email, role: "CITIZEN" });
        expect(cookieOf(res)).not.toBe(cookie);
    });

    it("lets only one of several parallel refreshes succeed, without ending the session", async () => {
        const cookie = await login();
        const results = await Promise.all(Array.from({ length: 5 }, () => refresh(cookie)));
        expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401, 401, 401]);
        expect((await refresh(cookieOf(results.find((r) => r.status === 200)!))).status).toBe(200);
    });

    it("ends the whole session when an old token is reused later", async () => {
        const stolen = await login();
        const current = cookieOf(await refresh(stolen));
        await age(60_000);
        const reuse = await refresh(stolen);
        expect([reuse.status, reuse.body.code]).toEqual([401, "TOKEN_REUSE"]);
        expect((await refresh(current)).status).toBe(401);
    });

    it("refuses an expired token", async () => {
        const cookie = await login();
        await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
        expect((await refresh(cookie)).status).toBe(401);
    });

    it("revokes the token on logout", async () => {
        const cookie = await login();
        expect((await post("logout", undefined, { cookie, "x-token-jti": randomUUID() })).status).toBe(200);
        expect((await refresh(cookie)).status).toBe(401);
    });
});

describe("login", () => {
    it("takes as long for an unknown email as for a wrong password (S-13)", async () => {
        const median = async (address: string) => {
            const times: number[] = [];
            for (let i = 0; i < 7; i++) {
                const start = performance.now();
                expect((await post("login", { email: address, password: "wrong" })).status).toBe(401);
                times.push(performance.now() - start);
            }
            return times.sort((a, b) => a - b)[3];
        };
        expect(await median(`${randomUUID()}@test.local`)).toBeGreaterThan((await median(email)) / 2);
    });

    it("treats an email the same in any letter case (S-14)", async () => {
        expect((await post("register", { email: email.toUpperCase(), password })).status).toBe(409);
        expect((await post("login", { email: email.toUpperCase(), password })).status).toBe(200);
    });

    it("still signs in an account stored in mixed case before this rule", async () => {
        const legacy = `Old.${randomBytes(4).toString("hex")}@Test.local`;
        await prisma.user.create({ data: { email: legacy, passwordHash: await bcrypt.hash(password, 4) } });
        expect((await post("login", { email: legacy, password })).status).toBe(200);
        expect((await post("register", { email: legacy, password })).status).toBe(409);
    });
});
