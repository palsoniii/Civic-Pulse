import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient as AdminDb } from "../apps/admin-service/generated/client";
import { PrismaClient as ComplaintDb } from "../apps/complaint-service/generated/client";
import { PrismaClient as NotificationDb } from "../apps/notification-service/generated/client";
import { PrismaClient as UserDb } from "../apps/user-service/generated/client";
import { phonePhoto, postForm } from "../test-support/photos";
import { adminToken, databaseUrl, newComplaint, REDIS_URL, sleep, Stack } from "./harness";

// Two APIs and two workers of every service, for every test in this file.
const stack = new Stack();
const users = new UserDb({ datasourceUrl: databaseUrl("user-service") });
const complaints = new ComplaintDb({ datasourceUrl: databaseUrl("complaint-service") });
const admin = new AdminDb({ datasourceUrl: databaseUrl("admin-service") });
const notifications = new NotificationDb({ datasourceUrl: databaseUrl("notification-service") });
const redis = new Redis(REDIS_URL);
redis.on("error", () => undefined); // one test restarts Redis

type User = Awaited<ReturnType<Stack["signUp"]>>;
let exitCodes: Array<number | null> = [];

beforeAll(() => stack.start(2));
afterAll(async () => {
    exitCodes = await stack.stop();
    await Promise.all([users.$disconnect(), complaints.$disconnect(), admin.$disconnect(), notifications.$disconnect()]);
    redis.disconnect();
    expect(exitCodes.every((code) => code === 0), `exit codes ${exitCodes.join()}`).toBe(true);
});

const until = (check: () => Promise<unknown>, timeout = 20_000) => expect.poll(check, { timeout, interval: 200 });

describe("who may do what", () => {
    let owner: User;
    let other: User;
    let complaintId: string;
    let notificationId: string;
    let departmentId: string;
    let uploadId: string;
    const boss = adminToken();

    beforeAll(async () => {
        [owner, other] = await Promise.all([stack.signUp(), stack.signUp()]);
        complaintId = (await stack.call("POST", "/complaints", owner.token, newComplaint)).body.id;
        uploadId = (await stack.call("POST", "/media/uploads", owner.token, { complaintId, contentType: "image/png", size: 9 })).body.id;
        departmentId = (await stack.call("POST", "/admin/departments", boss, { name: `D ${randomUUID()}`, zone: "zone", contactEmail: "a@b.co" })).body.id;
        notificationId = await vi.waitFor(async () => (await stack.call("GET", "/notifications/me", owner.token)).body[0].id as string, { timeout: 20_000, interval: 200 });
    });

    type Row = [service: string, method: string, route: string, url: () => string, expected: [anonymous: number, owner: number, other: number, admin: number], body?: () => unknown];
    const matrix: Row[] = [
        // Public, so the answer is about the empty input and not about who asks
        ["users", "POST", "/register", () => "/users/register", [400, 400, 400, 400], () => ({})],
        ["users", "POST", "/login", () => "/users/login", [400, 400, 400, 400], () => ({})],
        ["users", "POST", "/refresh", () => "/users/refresh", [401, 401, 401, 401], () => ({})],
        ["users", "GET", "/:id/profile", () => `/users/${owner.id}/profile`, [401, 200, 403, 200]],
        ["users", "PATCH", "/:id/profile", () => `/users/${owner.id}/profile`, [401, 200, 403, 403], () => ({ phone: "+49" })],

        ["complaints", "POST", "/", () => "/complaints", [401, 201, 201, 201], () => newComplaint],
        ["complaints", "GET", "/", () => "/complaints", [401, 200, 200, 200]],
        ["complaints", "GET", "/my", () => "/complaints/my", [401, 200, 200, 200]],
        ["complaints", "GET", "/:id", () => `/complaints/${complaintId}`, [401, 200, 200, 200]],
        ["complaints", "GET", "/:id/history", () => `/complaints/${complaintId}/history`, [401, 200, 200, 200]],
        ["complaints", "PATCH", "/:id/status", () => `/complaints/${complaintId}/status`, [401, 403, 403, 200], () => ({ status: "IN_PROGRESS" })],

        ["admin", "GET", "/departments", () => "/admin/departments", [401, 403, 403, 200]],
        ["admin", "POST", "/departments", () => "/admin/departments", [401, 403, 403, 201], () => ({ name: randomUUID(), zone: "zone", contactEmail: "a@b.co" })],
        ["admin", "GET", "/assignments", () => "/admin/assignments", [401, 403, 403, 200]],
        ["admin", "POST", "/complaints/:id/assign", () => `/admin/complaints/${complaintId}/assign`, [401, 403, 403, 200], () => ({ departmentId })],
        ["admin", "GET", "/dashboard/summary", () => "/admin/dashboard/summary", [401, 403, 403, 200]],
        ["admin", "GET", "/sla/violations", () => "/admin/sla/violations", [401, 403, 403, 200]],

        ["notifications", "GET", "/me", () => "/notifications/me", [401, 200, 200, 200]],
        ["notifications", "PATCH", "/:id/read", () => `/notifications/${notificationId}/read`, [401, 200, 403, 403], () => ({})],
        ["notifications", "GET", "/preferences", () => "/notifications/preferences", [401, 200, 200, 200]],
        ["notifications", "PATCH", "/preferences", () => "/notifications/preferences", [401, 200, 200, 200], () => ({ smsEnabled: false })],

        ["media", "POST", "/uploads", () => "/media/uploads", [401, 201, 403, 403], () => ({ complaintId, contentType: "image/png", size: 9 })],
        ["media", "GET", "/uploads", () => `/media/uploads?complaintId=${complaintId}`, [401, 200, 200, 200]],
        ["media", "POST", "/uploads/:id/confirm", () => `/media/uploads/${uploadId}/confirm`, [401, 202, 404, 404], () => ({})],
        // For other services only, so not even an admin gets through
        ["media", "POST", "/links", () => "/media/links", [401, 403, 403, 403], () => ({ keys: [] })],
        ["complaints", "GET", "/:id/owner", () => `/complaints/${complaintId}/owner`, [401, 403, 403, 403]],
        // Last: it ends the sessions used above
        ["users", "POST", "/logout", () => "/users/logout", [401, 200, 200, 200], () => ({})],
    ];

    it.each(matrix)("%s %s %s", async (_service, method, _route, url, expected, body) => {
        const actual: number[] = [];
        for (const token of [undefined, owner.token, other.token, boss]) {
            actual.push((await stack.call(method, url(), token, body?.())).status);
        }
        expect(actual).toEqual(expected);
    });

    it("has a row for every route", () => {
        const files: Record<string, string> = {
            users: "user-service/src/routes/auth.routes.ts user-service/src/routes/profile.routes.ts",
            complaints: "complaint-service/src/routes/complaint.routes.ts",
            admin: "admin-service/src/routes/admin.routes.ts",
            notifications: "notification-service/src/routes/notification.routes.ts",
            media: "media-service/src/routes/media.routes.ts",
        };
        const routes = Object.entries(files).flatMap(([service, names]) => names.split(" ").flatMap((name) => {
            const source = readFileSync(path.resolve(__dirname, "../apps", name), "utf8");
            return [...source.matchAll(/router\.(get|post|put|patch|delete)\("([^"]+)"/g)].map((m) => `${service} ${m[1].toUpperCase()} ${m[2]}`);
        }));
        expect(routes.length).toBeGreaterThan(20);
        expect(matrix.map(([service, method, route]) => `${service} ${method} ${route}`)).toEqual(expect.arrayContaining(routes));
    });

    it("refuses a token after logout", async () => {
        expect((await stack.call("GET", "/complaints", owner.token)).status).toBe(401);
    });
});

it("takes a complaint from sign-up to the reporter being told it is resolved", async () => {
    const citizen = await stack.signUp();
    const boss = adminToken();
    const { body: { id } } = await stack.call("POST", "/complaints", citizen.token, newComplaint);
    const { body: department } = await stack.call("POST", "/admin/departments", boss, { name: randomUUID(), zone: "zone", contactEmail: "a@b.co" });
    expect((await stack.call("POST", `/admin/complaints/${id}/assign`, boss, { departmentId: department.id })).status).toBe(200);
    for (const status of ["IN_PROGRESS", "RESOLVED"]) {
        expect((await stack.call("PATCH", `/complaints/${id}/status`, boss, { status })).status).toBe(200);
    }

    const received = async () => (await stack.call("GET", "/notifications/me", citizen.token)).body
        .filter((n: { channel: string }) => n.channel === "IN_APP").map((n: { eventType: string }) => n.eventType).sort();
    await until(received).toEqual(["complaint.assigned", "complaint.created", "complaint.status_changed", "complaint.status_changed"]);
    await until(async () => stack.mail.mails.filter((m) => m.to === citizen.email).map((m) => m.subject).sort()).toEqual([
        expect.stringContaining("Received"), expect.stringContaining("IN_PROGRESS"),
        "CivicPulse - Your Complaint Has Been Resolved", "Welcome to CivicPulse",
    ]);
});

/**
 * Everything that was accepted has arrived everywhere, exactly once. A worker that was killed while it sent an email
 * may have sent it: only then may that one arrive twice, with the same Message-ID.
 */
async function expectNothingLostOrRepeated(created: Array<{ id: string; reporter: User; status: string; changes: number }>, mayRepeat = 0): Promise<void> {
    const reporters = new Map(created.map((c) => [c.reporter.id, c.reporter]));
    await until(async () => [
        await users.outbox.count({ where: { published: false } }),
        await complaints.outbox.count({ where: { published: false } }),
        await admin.outbox.count({ where: { published: false } }),
        await notifications.notificationLog.count({ where: { userId: { in: [...reporters.keys()] }, status: { not: "SENT" } } }),
    ], 45_000).toEqual([0, 0, 0, 0]);
    await until(async () => {
        const views = new Map((await admin.complaintView.findMany()).map((v) => [v.id, v.status]));
        return created.filter((c) => views.get(c.id) !== c.status).length;
    }, 45_000).toBe(0);

    for (const { id, email } of reporters.values()) {
        const mine = created.filter((c) => c.reporter.id === id);
        const events = mine.length + mine.reduce((sum, c) => sum + c.changes, 0);
        await until(() => notifications.notificationLog.count({ where: { userId: id, channel: "IN_APP" } }), 45_000).toBe(events);
        await until(async () => new Set(stack.mail.mails.filter((m) => m.to === email).map((m) => m.id)).size, 45_000).toBe(events + 1); // and the welcome
    }
    await sleep(1000); // time for a duplicate to show up
    const emails = new Set([...reporters.values()].map((r) => r.email));
    const ids = stack.mail.mails.filter((m) => emails.has(m.to)).map((m) => m.id);
    expect(ids.length - new Set(ids).size).toBeLessThanOrEqual(mayRepeat);
    expect(await redis.exists("complaints:events:dead", "user:events:dead")).toBe(0);
}

/** Files complaints and moves each one on, a few at a time, until `stop` says so. Every answer must be a success. */
async function traffic(reporters: User[], stop: () => boolean) {
    const created: Array<{ id: string; reporter: User; status: string; changes: number }> = [];
    const failures: string[] = [];
    await Promise.all(reporters.map(async (reporter) => {
        while (!stop()) {
            const boss = adminToken(); // a new one each time: 100 requests a minute per user
            const { status, body } = await stack.call("POST", "/complaints", reporter.token, newComplaint);
            if (status !== 201) { failures.push(`create ${status}`); continue; }
            const complaint = { id: body.id as string, reporter, status: "OPEN", changes: 0 };
            created.push(complaint);
            for (const next of ["IN_PROGRESS", "RESOLVED"]) {
                const res = await stack.call("PATCH", `/complaints/${complaint.id}/status`, boss, { status: next });
                if (res.status === 200) { complaint.status = next; complaint.changes += 1; } else failures.push(`change ${res.status}`);
            }
            await sleep(650); // stays below 100 requests a minute per user, however fast the answers are
        }
    }));
    return { created, failures };
}

it("replaces every instance under load: no failed request, no lost event, no duplicate", async () => {
    const reporters = await Promise.all(Array.from({ length: 9 }, () => stack.signUp()));
    let done = false;
    const load = traffic(reporters, () => done);

    const old = [...stack.instances];
    for (const instance of old) {
        await stack.launch(instance.service, instance.mode);
        expect(await stack.terminate(instance), instance.log.slice(-1500)).toBe(0);
    }
    done = true;
    const { created, failures } = await load;
    expect(failures).toEqual([]);
    expect(created.length).toBeGreaterThan(20);
    await expectNothingLostOrRepeated(created);
}, 180_000);

it("delivers everything after instances are killed without warning", async () => {
    const reporters = await Promise.all(Array.from({ length: 5 }, () => stack.signUp()));
    let done = false;
    const load = traffic(reporters, () => done);
    await sleep(500);
    for (const service of ["notification-service", "admin-service"]) {
        const [victim] = stack.only(service, "worker");
        victim.process.kill("SIGKILL");
        await victim.exit;
        stack.instances = stack.instances.filter((i) => i !== victim);
        await stack.launch(service, "worker");
    }
    done = true;
    const { created, failures } = await load;
    expect(failures).toEqual([]);

    // The killed worker may have reserved one email, for five minutes. Nobody else sends it until then, so let them pass
    const mine = { userId: { in: reporters.map((r) => r.id) }, status: "PENDING" as const };
    await until(() => notifications.notificationLog.count({ where: { ...mine, attempts: 0 } }), 45_000).toBe(0);
    await sleep(2000); // the others have finished theirs
    const { count } = await notifications.notificationLog.updateMany({ where: mine, data: { nextAttemptAt: new Date() } });
    expect(count).toBeLessThanOrEqual(1);
    await expectNothingLostOrRepeated(created, count);
}, 120_000);

it("recovers by itself when Redis restarts", async () => {
    const reporters = await Promise.all(Array.from({ length: 5 }, () => stack.signUp()));
    let done = false;
    const load = traffic(reporters, () => done);
    await sleep(500);
    execFileSync("docker", ["stop", "civicpulse-test-redis-1"]);
    await sleep(1000);
    execFileSync("docker", ["start", "civicpulse-test-redis-1"]);
    await until(async () => stack.instances.every((i) => i.ready)).toBe(true);
    await sleep(1000);
    done = true;
    const { created, failures } = await load;
    // Refused quickly and on purpose while Redis was away (503), or no instance was ready (502)
    expect(failures.filter((f) => !/ 50[23]$/.test(f))).toEqual([]);
    expect(stack.instances.every((i) => i.process.exitCode === null)).toBe(true);
    await expectNothingLostOrRepeated(created);
}, 120_000);

const DATABASE_SERVICES = ["user-service", "complaint-service", "admin-service", "notification-service", "media-service"];
const inApp = (userId: string) => notifications.notificationLog.count({ where: { userId, channel: "IN_APP" } });

it("accepts complaints with every worker stopped, and delivers their notifications once workers return", async () => {
    const citizen = await stack.signUp();
    await until(async () => stack.mail.mails.filter((m) => m.to === citizen.email).length).toBe(1);
    await Promise.all(DATABASE_SERVICES.flatMap((service) => stack.only(service, "worker")).map((i) => stack.terminate(i)));

    const end = Date.now() + 2500;
    const { created, failures } = await traffic([citizen], () => Date.now() > end);
    expect(failures).toEqual([]);
    expect(created.length).toBeGreaterThan(2);
    const { body } = await stack.call("GET", `/complaints/${created[0].id}`, citizen.token);
    expect(body.status).toBe("RESOLVED");
    expect(await complaints.outbox.count({ where: { published: false } })).toBe(created.length * 3);
    expect(await inApp(citizen.id)).toBe(0);

    await Promise.all(DATABASE_SERVICES.flatMap((service) => [stack.launch(service, "worker"), stack.launch(service, "worker")]));
    await expectNothingLostOrRepeated(created);
}, 90_000);

it("keeps processing with every API stopped", async () => {
    const citizen = await stack.signUp();
    // Held back until the APIs are gone, so what follows is the workers' doing alone
    await Promise.all(stack.only("complaint-service", "worker").map((i) => stack.terminate(i)));
    const { body: { id } } = await stack.call("POST", "/complaints", citizen.token, newComplaint);
    await Promise.all(DATABASE_SERVICES.flatMap((service) => stack.only(service, "api")).map((i) => stack.terminate(i)));
    expect((await stack.call("GET", "/complaints", citizen.token)).status).toBeGreaterThanOrEqual(500);

    await Promise.all([stack.launch("complaint-service", "worker"), stack.launch("complaint-service", "worker")]);
    await until(() => inApp(citizen.id)).toBe(1);
    await until(async () => (await admin.complaintView.findUnique({ where: { id } }))?.status).toBe("OPEN");
    await until(async () => stack.mail.mails.filter((m) => m.to === citizen.email).length).toBe(2);

    await Promise.all(DATABASE_SERVICES.flatMap((service) => [stack.launch(service, "api"), stack.launch(service, "api")]));
    expect((await stack.call("GET", "/complaints", citizen.token)).status).toBe(200);
}, 90_000);

it("handles each event once although both workers take part and every event is delivered several times", async () => {
    const userId = randomUUID();
    const events = Array.from({ length: 60 }, () => randomUUID());
    const pipeline = redis.pipeline();
    for (const event_id of events) {
        const data = JSON.stringify({
            event_id, event_type: "complaint.created", timestamp: new Date().toISOString(), service_origin: "test",
            payload: { complaint_id: randomUUID(), reporter_id: userId, category: "OTHER", priority: "LOW", status: "OPEN", created_at: new Date().toISOString() },
        });
        // Next to each other, so that both workers get hold of the same event at the same time
        for (let copy = 0; copy < 4; copy += 1) pipeline.xadd("complaints:events", "*", "data", data);
    }
    await pipeline.exec();

    await until(async () => ((await redis.xpending("complaints:events", "notification-group")) as [number])[0]).toBe(0);
    await until(() => inApp(userId)).toBe(events.length);
    await sleep(1000);
    expect(await inApp(userId)).toBe(events.length);

    const consumers = (await redis.xinfo("CONSUMERS", "complaints:events", "notification-group")) as Array<Array<string | number>>;
    const active = consumers.filter((c) => Number(c[c.indexOf("inactive") + 1]) >= 0 && Number(c[c.indexOf("inactive") + 1]) < 5000);
    expect(active).toHaveLength(2);
});

describe("observability", () => {
    const metrics = (service: string, mode: "api" | "worker" = "api") =>
        Promise.all(stack.only(service, mode).map(async (i) => (await fetch(i.metricsUrl)).text()));
    /** The sum over all instances of every series that has these parts */
    const total = async (service: string, mode: "api" | "worker", ...parts: string[]) =>
        (await metrics(service, mode)).join("\n").split("\n").filter((line) => parts.every((part) => line.includes(part)))
            .reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(" "))), 0);
    const spansOf = (traceId: string) => stack.collector.spans.filter((s) => s.traceId === traceId);
    afterEach(() => { stack.collector.mode = "up"; });

    it("follows a complaint from the request to the email in one trace", async () => {
        const citizen = await stack.signUp();
        const { headers, body } = await stack.call("POST", "/complaints", citizen.token, newComplaint);
        const traceId = headers.get("x-trace-id")!;
        expect(traceId).toMatch(/^[0-9a-f]{32}$/);
        expect(headers.get("x-route")).toBeNull();

        const names = () => spansOf(traceId).map((s) => `${s.service}: ${s.name}`).sort();
        await until(async () => names()).toEqual([
            "admin-service: complaint.created admin-projection-group",
            "complaint-service: POST /api/v1/complaints",
            "complaint-service: outbox complaint.created",
            "gateway: POST /api/v1/complaints",
            "notification-service: complaint.created notification-group",
            "notification-service: send EMAIL",
        ]);
        // One tree: a single root, and nobody's parent is missing
        const spans = spansOf(traceId);
        const roots = spans.filter((s) => !s.parentSpanId);
        expect(roots.map((s) => s.service)).toEqual(["gateway"]);
        const ids = new Set(spans.map((s) => s.spanId));
        expect(spans.filter((s) => s.parentSpanId && !ids.has(s.parentSpanId))).toEqual([]);

        // The same id is in the log lines of every service that took part
        for (const service of ["gateway", "complaint-service"]) {
            expect(stack.only(service, "api").map((i) => i.log).join("")).toContain(`"trace_id":"${traceId}"`);
        }
        expect(body.id).toBeTruthy();
    });

    it("keeps an id that the client sends, but not its trace", async () => {
        const citizen = await stack.signUp();
        const foreign = "a".repeat(32);
        const { headers } = await stack.call("GET", "/complaints/my", citizen.token, undefined, {
            "x-trace-id": "my-own-id", traceparent: `00-${foreign}-${"b".repeat(16)}-01`,
        });
        expect(headers.get("x-trace-id")).toBe("my-own-id");
        const line = () => stack.only("gateway", "api").flatMap((i) => i.log.split("\n")).find((l) => l.includes('"request_id":"my-own-id"'));
        await until(async () => line()).toBeTruthy(); // the log arrives through a pipe, a moment after the answer
        const { trace_id: traceId } = JSON.parse(line()!) as { trace_id: string };
        await until(async () => spansOf(traceId).length).toBe(2);
        expect(spansOf(foreign)).toEqual([]);
    });

    it("counts requests by route, and events by outcome", async () => {
        const citizen = await stack.signUp();
        const { body: { id } } = await stack.call("POST", "/complaints", citizen.token, newComplaint);
        const byRoute = (service: string) => total(service, "api", "http_request_duration_seconds_count", 'method="GET"', 'route="/api/v1/complaints/:id"', 'status="200"');
        const before = await Promise.all([byRoute("gateway"), byRoute("complaint-service")]);
        for (let i = 0; i < 3; i += 1) await stack.call("GET", `/complaints/${id}`, citizen.token);
        await until(() => Promise.all([byRoute("gateway"), byRoute("complaint-service")])).toEqual(before.map((n) => n + 3));

        // Errors keep their route as well
        const missing = () => total("gateway", "api", "http_request_duration_seconds_count", 'route="/api/v1/complaints/:id"', 'status="404"');
        const missingBefore = await missing();
        await stack.call("GET", `/complaints/${randomUUID()}`, citizen.token);
        await until(missing).toBe(missingBefore + 1);

        expect(await total("notification-service", "worker", "event_handler_duration_seconds_count", 'group="notification-group"', 'outcome="success"')).toBeGreaterThan(0);
        const [text] = await metrics("complaint-service", "worker");
        for (const name of ["outbox_waiting", "outbox_oldest_age_seconds", "event_consumer_lag", "event_pending", "event_dead_letters", "event_dead_letters_added", "process_resident_memory_bytes", "nodejs_eventloop_lag_seconds"]) {
            expect(text, name).toMatch(new RegExp(`^${name}\\{.*service="complaint-service",run_mode="worker",version="e2e"\\} \\d`, "m"));
        }
        // Not on the public port
        expect((await fetch(`${stack.only("gateway", "api")[0].url}/metrics`)).status).toBe(404);
    });

    it("shows events piling up in the outbox while its workers are gone", async () => {
        const citizen = await stack.signUp();
        await Promise.all(stack.only("complaint-service", "worker").map((i) => stack.terminate(i)));
        await stack.call("POST", "/complaints", citizen.token, newComplaint);
        await sleep(1100);
        const [text] = await metrics("complaint-service");
        expect(Number(/^outbox_waiting\{.*\} (.*)$/m.exec(text)?.[1])).toBeGreaterThanOrEqual(1);
        expect(Number(/^outbox_oldest_age_seconds\{.*\} (.*)$/m.exec(text)?.[1])).toBeGreaterThan(1);
        await Promise.all([stack.launch("complaint-service", "worker"), stack.launch("complaint-service", "worker")]);
        await until(async () => /^outbox_waiting\{.*\} (.*)$/m.exec((await metrics("complaint-service"))[0])?.[1]).toBe("0");
    });

    it.each(["refusing", "hanging"] as const)("answers as fast as ever while the trace collector is %s", async (mode) => {
        const citizen = await stack.signUp();
        const measure = async () => {
            const times: number[] = [];
            for (let i = 0; i < 40; i += 1) {
                const start = performance.now();
                expect((await stack.call("GET", "/complaints/my", citizen.token)).status).toBe(200);
                times.push(performance.now() - start);
            }
            return times.sort((a, b) => a - b)[20];
        };
        const normal = await measure();
        stack.collector.mode = mode;
        await sleep(5500); // the first batch has run into the problem by now
        expect(await measure()).toBeLessThan(normal + 50);
        expect((await stack.call("POST", "/complaints", citizen.token, newComplaint)).status).toBe(201);
        await until(async () => stack.mail.mails.filter((m) => m.to === citizen.email).length).toBe(2);
        // Nor does it hold up a shutdown
        const [victim] = stack.only("complaint-service", "api");
        const start = performance.now();
        expect(await stack.terminate(victim)).toBe(0);
        expect(performance.now() - start).toBeLessThan(5000);
        await stack.launch("complaint-service", "api");
    });

    it("has no personal data in metrics or traces", async () => {
        const citizen = await stack.signUp();
        const description = `Secret ${randomUUID()} description`;
        const { headers, body: { id } } = await stack.call("POST", "/complaints", citizen.token, { ...newComplaint, description });
        await stack.call("GET", `/complaints/${id}`, citizen.token);
        await stack.call("GET", `/users/${citizen.id}/profile`, citizen.token);
        await stack.call("GET", `/nope/${citizen.email}`, citizen.token);
        await until(async () => spansOf(headers.get("x-trace-id")!).length).toBe(6);
        await sleep(5500); // everything else is sent by now
        const everything = stack.collector.raw + (await Promise.all(["gateway", ...DATABASE_SERVICES].map((s) => metrics(s)))).flat().join("")
            + (await Promise.all(DATABASE_SERVICES.map((s) => metrics(s, "worker")))).flat().join("");
        expect(everything).toContain("/api/v1/users/:id/profile");
        for (const secret of [citizen.email, citizen.id, citizen.token, id, description]) expect(everything.includes(secret), secret).toBe(false);
        expect(everything).not.toMatch(/@example\.com|eyJ|[0-9a-f]{8}-[0-9a-f]{4}-4/);
    });
});

describe("photos", () => {
    let citizen: User;
    let complaintId: string;
    beforeEach(async () => {
        citizen = await stack.signUp();
        complaintId = (await stack.call("POST", "/complaints", citizen.token, newComplaint)).body.id;
    });
    afterEach(() => { stack.storage.set("up"); });

    const start = () => stack.call("POST", "/media/uploads", citizen.token, { complaintId, contentType: "image/jpeg", size: 1000 });
    const confirm = (id: string) => stack.call("POST", `/media/uploads/${id}/confirm`, citizen.token);
    const photos = async (): Promise<Array<{ mediaUrl: string }>> => (await stack.call("GET", `/complaints/${complaintId}`, citizen.token)).body.mediaRefs;
    const states = async (): Promise<string[]> =>
        (await stack.call("GET", `/media/uploads?complaintId=${complaintId}`, citizen.token)).body.map((u: { status: string }) => u.status);
    const sendPhoto = async (): Promise<string> => {
        const { body } = await start();
        expect(await postForm(body, await phonePhoto())).toBeLessThan(300);
        return body.id;
    };

    it("go from the browser to the complaint, for everyone who may see it", async () => {
        expect(await photos()).toEqual([]); // now cached without photos
        const id = await sendPhoto();
        const answers = await Promise.all([confirm(id), confirm(id)]);
        expect(answers.map((r) => r.status)).toEqual([202, 202]);
        await until(async () => (await photos()).length).toBe(1);
        await sleep(1000);
        expect(await photos()).toHaveLength(1);

        const other = await stack.signUp();
        const [{ mediaUrl }] = (await stack.call("GET", `/complaints/${complaintId}`, other.token)).body.mediaRefs;
        const photo = Buffer.from(await (await fetch(mediaUrl)).arrayBuffer());
        expect(photo.subarray(8, 12).toString()).toBe("WEBP");
        expect(photo.includes("SecretCam")).toBe(false);
    });

    it("survive a worker that is killed halfway", async () => {
        const id = await sendPhoto();
        stack.storage.set("hanging"); // the worker gets stuck reading the file
        await confirm(id);
        await until(async () => stack.storage.waiting).toBeGreaterThan(0);
        for (const victim of stack.only("media-service", "worker")) {
            victim.process.kill("SIGKILL");
            await victim.exit;
            stack.instances = stack.instances.filter((i) => i !== victim);
        }
        expect(await states()).toEqual(["PROCESSING"]);
        stack.storage.set("up");
        await Promise.all([stack.launch("media-service", "worker"), stack.launch("media-service", "worker")]);
        await until(async () => (await photos()).length, 30_000).toBe(1);
        expect(await states()).toEqual(["READY"]);
    }, 60_000);

    it("wait while storage is down, and never hold up the complaint", async () => {
        const id = await sendPhoto();
        stack.storage.set("down");
        const { body: form } = await start();
        await expect(postForm(form, Buffer.from("x"))).rejects.toThrow(); // the browser sees this and can try again
        expect((await stack.call("POST", "/complaints", citizen.token, newComplaint)).status).toBe(201);
        expect((await confirm(id)).status).toBe(202);
        await sleep(3000);
        expect(await states()).toEqual(["PROCESSING"]);
        expect((await stack.call("GET", `/complaints/${complaintId}`, citizen.token)).status).toBe(200);
        stack.storage.set("up");
        await until(async () => (await photos()).length, 30_000).toBe(1);
        expect(await postForm(form, await phonePhoto())).toBeLessThan(300); // the same form still works
    }, 60_000);
});
