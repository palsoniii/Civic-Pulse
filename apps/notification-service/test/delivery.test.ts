import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "@civicpulse/shared-types";
import { processOnce } from "@civicpulse/shared-redis";
import { as, serve } from "../../../test-support/http";
import { buildApp } from "../src/app";
import { prisma } from "../src/prisma/client";
import { deliverNext } from "../src/services/delivery.service";
import { handleComplaintEvent, handleUserEvent } from "../src/services/event.service";
import { upsertPreferences } from "../src/services/preference.service";

const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({
    default: {
        createTestAccount: async () => ({ user: "ethereal-user", pass: "ethereal-pass" }),
        createTransport: () => ({ sendMail }),
        getTestMessageUrl: () => false,
    },
}));

let userId: string;
beforeEach(async () => {
    userId = randomUUID();
    sendMail.mockReset().mockResolvedValue({});
    await prisma.notificationLog.deleteMany();
});

const event = (event_type: string, payload: object, timestamp = new Date()): AppEvent =>
    ({ event_id: randomUUID(), event_type, timestamp: timestamp.toISOString(), service_origin: "test", payload: { ...payload } });
const statusEvent = (to_status = "IN_PROGRESS") =>
    event("complaint.status_changed", { complaint_id: randomUUID(), reporter_id: userId, from_status: "OPEN", to_status });
const contact = (email: string, at = new Date(), phone?: string) =>
    handleUserEvent(event("user.updated", { user_id: userId, email, phone }, at), prisma);
const deliverAll = async () => { while (await deliverNext()); };
const logs = (channel: string) => prisma.notificationLog.findMany({ where: { userId, channel } });
const makeDue = () => prisma.notificationLog.updateMany({ where: { status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });

it("writes to the address from the user events (D-08)", async () => {
    await contact("real@example.com");
    await handleComplaintEvent(statusEvent(), prisma);
    await deliverAll();
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: "real@example.com" });
    expect(await logs("EMAIL")).toMatchObject([{ status: "SENT", attempts: 1 }]);
});

it("keeps the newest address when events arrive out of order", async () => {
    await contact("new@example.com", new Date(2000));
    await contact("old@example.com", new Date(1000));
    expect((await prisma.contact.findUnique({ where: { userId } }))?.email).toBe("new@example.com");
});

it("retries a failed email later, without repeating the in-app message or another email (D-08)", async () => {
    await contact("a@example.com");
    await handleComplaintEvent(statusEvent(), prisma);
    sendMail.mockRejectedValueOnce(new Error("mail server down"));
    await deliverAll();
    expect(await logs("EMAIL")).toMatchObject([{ status: "PENDING", attempts: 1, errorMessage: expect.stringContaining("mail server down") }]);

    await makeDue();
    await deliverAll();
    expect(await logs("EMAIL")).toMatchObject([{ status: "SENT", attempts: 2, errorMessage: null }]);
    expect(await logs("IN_APP")).toHaveLength(1);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[1][0].messageId).toBe(sendMail.mock.calls[0][0].messageId);
});

it("sends as soon as the contact arrives when the complaint event comes first", async () => {
    await handleComplaintEvent(statusEvent(), prisma);
    await deliverAll();
    expect(sendMail).not.toHaveBeenCalled();
    await contact("late@example.com");
    await deliverAll();
    expect(await logs("EMAIL")).toMatchObject([{ status: "SENT", attempts: 1 }]);
});

it("gives up when no contact arrives for two hours", async () => {
    await handleComplaintEvent(statusEvent(), prisma);
    await prisma.notificationLog.updateMany({ where: { userId }, data: { sentAt: new Date(Date.now() - 2 * 3600_000 - 1000) } });
    await deliverAll();
    expect(sendMail).not.toHaveBeenCalled();
    expect(await logs("EMAIL")).toMatchObject([{ status: "FAILED", nextAttemptAt: null, errorMessage: expect.stringContaining("No contact") }]);
});

it("gives up after the eighth failed attempt", async () => {
    await contact("a@example.com");
    await handleComplaintEvent(statusEvent(), prisma);
    sendMail.mockRejectedValue(new Error("mail server down"));
    for (let i = 0; i < 8; i += 1) { await makeDue(); await deliverAll(); }
    expect(sendMail).toHaveBeenCalledTimes(8);
    expect(await logs("EMAIL")).toMatchObject([{ status: "FAILED", attempts: 8, nextAttemptAt: null }]);
});

it("sends each message once with several instances delivering (D-03)", async () => {
    await contact("a@example.com");
    sendMail.mockImplementation(async () => { await new Promise((r) => { setTimeout(r, 20); }); });
    for (let i = 0; i < 5; i += 1) await handleComplaintEvent(statusEvent(), prisma);
    await Promise.all([deliverAll(), deliverAll(), deliverAll()]);
    expect(sendMail).toHaveBeenCalledTimes(5);
});

it("fails the whole event when the in-app message cannot be saved, so it is retried (D-18)", async () => {
    const e = statusEvent();
    await expect(processOnce(prisma, "g", e, async (ev, tx) => {
        await handleComplaintEvent(ev, tx);
        throw new Error("database error");
    })).rejects.toThrow();
    expect(await logs("IN_APP")).toHaveLength(0);
    await processOnce(prisma, "g", e, handleComplaintEvent);
    expect(await logs("IN_APP")).toHaveLength(1);
});

it("respects preferences, and sends an SMS only for a resolved complaint", async () => {
    await contact("a@example.com", new Date(), "+49123");
    await upsertPreferences(userId, { emailEnabled: false, smsEnabled: true });
    await handleComplaintEvent(statusEvent("IN_PROGRESS"), prisma);
    await handleComplaintEvent(statusEvent("RESOLVED"), prisma);
    await deliverAll();
    expect(sendMail).not.toHaveBeenCalled();
    expect(await logs("SMS")).toMatchObject([{ status: "SENT" }]);
    expect(await logs("IN_APP")).toHaveLength(2);
});

it("welcomes a new user once, and nobody on an update", async () => {
    await handleUserEvent(event("user.registered", { user_id: userId, email: "w@example.com" }), prisma);
    await contact("w@example.com", new Date(Date.now() + 1000));
    await deliverAll();
    expect(sendMail.mock.calls.map(([mail]) => mail.subject)).toEqual(["Welcome to CivicPulse"]);
});

it("lists only the in-app messages, not the emails and SMS about the same events", async () => {
    await upsertPreferences(userId, { smsEnabled: true });
    await handleUserEvent(event("user.registered", { user_id: userId, email: "a@example.com" }), prisma);
    await handleComplaintEvent(statusEvent("RESOLVED"), prisma);
    expect([await logs("EMAIL"), await logs("SMS")]).toMatchObject([{ length: 2 }, { length: 1 }]);
    const api = await serve(buildApp());
    const { body } = await api.call("GET", "/api/v1/notifications/me", as({ id: userId, role: "CITIZEN" }));
    await api.close();
    expect(body).toMatchObject([{ channel: "IN_APP", eventType: "complaint.status_changed" }]);
});
