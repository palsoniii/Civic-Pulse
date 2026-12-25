import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { prisma } from "../src/prisma/client";
import { publishContacts } from "../src/scripts/publish-contacts";

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());

const gateway = as({ id: "", role: "" });
const register = (email: string) => api.call("POST", "/api/v1/users/register", gateway, { email, password: "long-enough-password", phone: "+49" });
const events = async (key: string) =>
    (await prisma.outbox.findMany({ where: { key }, orderBy: { seq: "asc" } })).map((row) => JSON.parse(row.payload));

it("saves the user and the event together (D-04)", async () => {
    const email = `${randomUUID()}@test.local`;
    const { body } = await register(email);
    expect(await events(body.id)).toMatchObject([{ event_type: "user.registered", payload: { user_id: body.id, email, phone: "+49" } }]);
});

it("creates one account from parallel sign-ups and tells the others so (D-20)", async () => {
    const email = `${randomUUID()}@test.local`;
    const statuses = (await Promise.all([1, 2, 3, 4].map(() => register(email)))).map((r) => r.status);
    expect(statuses.sort()).toEqual([201, 409, 409, 409]);
});

it("announces a changed phone number, and leaves preferences to notification-service (D-16)", async () => {
    const { body: { id } } = await register(`${randomUUID()}@test.local`);
    const patch = (body: unknown) => api.call("PATCH", `/api/v1/users/${id}/profile`, as({ id, role: "CITIZEN" }), body);
    expect((await patch({ phone: "+1" })).body).toMatchObject({ id, phone: "+1" });
    expect((await events(id)).at(-1)).toMatchObject({ event_type: "user.updated", payload: { phone: "+1" } });
    expect((await patch({ preferences: { emailEnabled: false } })).status).toBe(400);
});

it("rejects a profile id that is not a UUID", async () => {
    expect((await api.call("GET", "/api/v1/users/nope/profile", as({ id: "x", role: "ADMIN" }))).status).toBe(400);
});

it("can announce accounts that existed before", async () => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, email: `${id}@test.local`, passwordHash: "x" } });
    expect(await publishContacts()).toBe(await prisma.user.count());
    expect(await events(id)).toHaveLength(1);
});
