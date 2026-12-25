import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { AppEvent } from "@civicpulse/shared-types";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { applyComplaintEvent } from "../src/events/complaint-projection";
import { prisma } from "../src/prisma/client";
import { getSlaViolations } from "../src/services/sla.service";

const admin = as({ id: randomUUID(), role: "ADMIN" });
let status = "OPEN";
let complaints: Server;
let api: Awaited<ReturnType<typeof serve>>;
let id: string;
let roads: string;
let water: string;

beforeAll(async () => {
    complaints = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: req.url!.split("/").pop(), reporterId: "r", category: "POTHOLE", priority: "HIGH", status }));
    });
    await new Promise<void>((resolve) => { complaints.listen(0, "127.0.0.1", resolve); });
    process.env.COMPLAINT_SERVICE_URL = `http://127.0.0.1:${(complaints.address() as AddressInfo).port}`;
    api = await serve(buildApp());
    await prisma.slaRule.upsert({
        where: { category_priority: { category: "POTHOLE", priority: "HIGH" } },
        create: { category: "POTHOLE", priority: "HIGH", resolutionHours: 24 }, update: { resolutionHours: 24 },
    });
});
afterAll(async () => { await api.close(); complaints.close(); });
beforeEach(async () => {
    status = "OPEN";
    id = randomUUID();
    [roads, water] = await Promise.all(["roads", "water"].map(async (name) =>
        (await prisma.department.create({ data: { name: `${name} ${id}`, zone: "z", contactEmail: "a@b.co" } })).id));
});

const assign = (departmentId: string) => api.call("POST", `/api/v1/admin/complaints/${id}/assign`, admin, { departmentId });
const count = async (department: string) =>
    (await api.call("GET", "/api/v1/admin/departments", admin)).body.find((d: { id: string }) => d.id === department)._count.assignments;

it.each(["RESOLVED", "CLOSED", "REJECTED"])("refuses to assign a %s complaint (D-15)", async (closed) => {
    status = closed;
    expect((await assign(roads)).status).toBe(409);
    expect(await prisma.assignment.count({ where: { complaintId: id } })).toBe(0);
});

it("assigns once when the same request arrives in parallel, with one event (D-15)", async () => {
    const statuses = (await Promise.all([assign(roads), assign(roads), assign(roads)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409, 409]);
    expect(await prisma.outbox.count({ where: { key: id, eventType: "complaint.assigned" } })).toBe(1);
});

it("replaces the department, and counts the complaint only for the current one", async () => {
    await assign(roads);
    expect((await assign(water)).status).toBe(200);
    const list = (await api.call("GET", "/api/v1/admin/assignments", admin)).body.filter((a: { complaintId: string }) => a.complaintId === id);
    expect(list).toMatchObject([{ departmentId: water }]);
    expect([await count(roads), await count(water)]).toEqual([0, 1]);
});

it("creates a department once from parallel requests (D-20)", async () => {
    const body = { name: `parks ${id}`, zone: "zz", contactEmail: "a@b.co" };
    const results = await Promise.all([1, 2, 3].map(() => api.call("POST", "/api/v1/admin/departments", admin, body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
});

it("rejects an id that is not a UUID", async () => {
    expect((await api.call("POST", "/api/v1/admin/complaints/nope/assign", admin, { departmentId: roads })).status).toBe(400);
});

const at = new Date("2026-01-01T00:00:00Z");
const hoursLater = (hours: number) => new Date(at.getTime() + hours * 3_600_000);
const event = (type: string, hours: number, payload: object): AppEvent =>
    ({ event_id: randomUUID(), event_type: type, timestamp: hoursLater(hours).toISOString(), service_origin: "test", payload: { complaint_id: id, reporter_id: "r", ...payload } });
const created = () => event("complaint.created", 0, { category: "POTHOLE", priority: "HIGH", status: "OPEN" });
const moved = (hours: number, to: string) => event("complaint.status_changed", hours, { to_status: to });
const violations = async (hours: number) => (await getSlaViolations(hoursLater(hours).getTime())).filter((v) => v.complaintId === id);

it("counts a violation once, from the first assignment, while OPEN or IN_PROGRESS (D-15)", async () => {
    await applyComplaintEvent(created(), prisma);
    await prisma.assignment.createMany({
        data: [
            { complaintId: id, departmentId: roads, assignedBy: "a", assignedAt: at },
            { complaintId: id, departmentId: water, assignedBy: "a", assignedAt: hoursLater(20) },
        ],
    });
    expect(await violations(24)).toEqual([]);
    expect(await violations(25)).toMatchObject([{ departmentId: water, hoursOverdue: 1 }]);
    await applyComplaintEvent(moved(26, "IN_PROGRESS"), prisma);
    expect(await violations(27)).toHaveLength(1);
    await applyComplaintEvent(moved(28, "RESOLVED"), prisma);
    expect(await violations(29)).toEqual([]);
});

it("ends up right when events arrive out of order (D-07)", async () => {
    const view = async () => (await prisma.complaintView.findUnique({ where: { id } }))?.status;
    const early = moved(1, "IN_PROGRESS");
    await expect(applyComplaintEvent(early, prisma)).rejects.toThrow("not in the view yet"); // the consumer retries it
    await applyComplaintEvent(created(), prisma);
    await applyComplaintEvent(moved(2, "RESOLVED"), prisma);
    await applyComplaintEvent(early, prisma);
    expect(await view()).toBe("RESOLVED");
    await applyComplaintEvent(created(), prisma);
    expect(await view()).toBe("RESOLVED");
});
