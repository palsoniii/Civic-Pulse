import { afterAll, beforeAll, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";

const admin = { id: "admin-1", role: "ADMIN" };
let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());

it("rejects a caller that only claims to be the gateway (S-06)", async () => {
    const forged = { ...as(admin), "x-internal-service": "gateway" };
    expect((await api.call("GET", "/api/v1/admin/departments", forged)).status).toBe(403);
    expect((await api.call("GET", "/api/v1/admin/departments")).status).toBe(403);
});

it("accepts a request signed by the gateway", async () => {
    expect((await api.call("GET", "/api/v1/admin/departments", as(admin))).status).not.toBe(403);
});
