import { afterAll, beforeAll, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";

const admin = { id: "admin-1", role: "ADMIN" };
let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());

it("rejects a caller that only claims to be the gateway (S-06)", async () => {
    const forged = { ...as(admin), "x-internal-service": "gateway" };
    expect((await api.call("GET", "/api/v1/users/abc/profile", forged)).status).toBe(403);
    expect((await api.call("GET", "/api/v1/users/abc/profile")).status).toBe(403);
});

it("accepts a request signed by the gateway", async () => {
    expect((await api.call("GET", "/api/v1/users/abc/profile", as(admin))).status).not.toBe(403);
});

it("requires the gateway on public routes too", async () => {
    expect((await api.call("POST", "/api/v1/users/login", {}, { email: "a@b.co", password: "x" })).status).toBe(403);
});
