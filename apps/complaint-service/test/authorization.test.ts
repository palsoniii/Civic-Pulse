import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";

const owner = { id: randomUUID(), role: "CITIZEN" };
const other = { id: randomUUID(), role: "CITIZEN" };
const admin = { id: randomUUID(), role: "ADMIN" };
const superadmin = { id: randomUUID(), role: "SUPERADMIN" };

let api: Awaited<ReturnType<typeof serve>>;
let url: string;

beforeAll(async () => { api = await serve(buildApp()); });
afterAll(() => api.close());
beforeEach(async () => {
    const { body } = await api.call("POST", "/api/v1/complaints", as(owner), {
        category: "POTHOLE", description: "A pothole that is long enough", lat: 1, lng: 1,
    });
    url = `/api/v1/complaints/${body.id}`;
});

describe("changing status (S-01)", () => {
    it.each([["the owner", owner], ["another citizen", other]])("is refused for %s", async (_name, user) => {
        const res = await api.call("PATCH", `${url}/status`, as(user), { status: "REJECTED" });
        expect(res.status).toBe(403);
        expect((await api.call("GET", url, as(admin))).body.status).toBe("OPEN");
    });

    it.each([["ADMIN", admin], ["SUPERADMIN", superadmin]])("is allowed for %s", async (_name, user) => {
        expect((await api.call("PATCH", `${url}/status`, as(user), { status: "IN_PROGRESS" })).status).toBe(200);
    });
});

describe("who can see identities (S-02)", () => {
    beforeEach(() => api.call("PATCH", `${url}/status`, as(admin), { status: "IN_PROGRESS" }));

    // The admin reads first on purpose: their response must not reach a citizen through the shared cache.
    it("hides reporterId and changedBy from other citizens", async () => {
        await api.call("GET", url, as(admin));
        const detail = await api.call("GET", url, as(other));
        expect(detail.body).not.toHaveProperty("reporterId");
        expect(detail.body.history).toHaveLength(1);
        expect(detail.body.history[0]).not.toHaveProperty("changedBy");

        const history = await api.call("GET", `${url}/history`, as(other));
        expect(history.body).toHaveLength(1);
        expect(history.body[0]).not.toHaveProperty("changedBy");

        await api.call("GET", "/api/v1/complaints?limit=100", as(admin));
        const list = await api.call("GET", "/api/v1/complaints?limit=100", as(other));
        expect(list.body.data.length).toBeGreaterThan(0);
        for (const complaint of list.body.data) expect(complaint).not.toHaveProperty("reporterId");
    });

    it.each([["the owner", owner], ["an admin", admin]])("shows them to %s", async (_name, user) => {
        await api.call("GET", url, as(other));
        const detail = await api.call("GET", url, as(user));
        expect(detail.body.reporterId).toBe(owner.id);
        expect(detail.body.history[0].changedBy).toBe(admin.id);
        expect((await api.call("GET", `${url}/history`, as(user))).body[0].changedBy).toBe(admin.id);
    });
});

it("returns 404 for the history of a missing complaint (D-23)", async () => {
    expect((await api.call("GET", `/api/v1/complaints/${randomUUID()}/history`, as(owner))).status).toBe(404);
});
