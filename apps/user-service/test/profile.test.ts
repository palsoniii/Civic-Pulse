import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { prisma } from "../src/prisma/client";

const id = randomUUID();
const url = `/api/v1/users/${id}/profile`;
let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
    api = await serve(buildApp());
    await prisma.user.create({ data: { id, email: `${id}@test.local`, passwordHash: "x", phone: "123" } });
});
afterAll(() => api.close());

it("refuses another citizen, even when the profile is cached (S-02)", async () => {
    await api.call("GET", url, as({ id, role: "CITIZEN" }));
    const res = await api.call("GET", url, as({ id: randomUUID(), role: "CITIZEN" }));
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain("@test.local");
});

it("does not reveal whether a user exists", async () => {
    const res = await api.call("GET", `/api/v1/users/${randomUUID()}/profile`, as({ id, role: "CITIZEN" }));
    expect(res.status).toBe(403);
});

it.each(["CITIZEN", "ADMIN", "SUPERADMIN"])("allows the owner or an admin (%s)", async (role) => {
    const res = await api.call("GET", url, as({ id: role === "CITIZEN" ? id : randomUUID(), role }));
    expect(res.status).toBe(200);
    expect(res.body.phone).toBe("123");
});
