import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sendMail = vi.hoisted(() => {
    process.env.LOG_LEVEL = "info"; // the SMS line is no error
    return vi.fn();
});
vi.mock("nodemailer", () => ({
    default: {
        createTestAccount: async () => ({ user: "ethereal-user", pass: "ethereal-pass" }),
        createTransport: () => ({ sendMail }),
        getTestMessageUrl: () => false,
    },
}));

let output = "";
beforeEach(() => {
    output = "";
    const stdout = (console as unknown as { _stdout: NodeJS.WriteStream })._stdout;
    vi.spyOn(stdout, "write").mockImplementation((chunk) => { output += String(chunk); return true; });
});
afterEach(() => vi.restoreAllMocks());

it("logs a failed email without the mail credentials or the address (S-10)", async () => {
    const { deliverNext } = await import("../src/services/delivery.service");
    const { handleUserEvent } = await import("../src/services/event.service");
    const { prisma } = await import("../src/prisma/client");
    await prisma.notificationLog.deleteMany();
    sendMail.mockRejectedValue(new Error("550 rejected <person@example.com>"));
    await handleUserEvent({
        event_id: "e1", event_type: "user.registered", timestamp: new Date().toISOString(), service_origin: "test",
        payload: { user_id: randomUUID(), email: "person@example.com" },
    }, prisma);
    await deliverNext();
    expect(output).toContain("delivery_failed");
    expect(output).toContain("550 rejected");
    expect(output).not.toContain("ethereal-");
    expect(output).not.toContain("person@example.com");
});

it("does not log phone numbers or message text (S-10)", async () => {
    const { sendSms } = await import("../src/dispatchers/sms.dispatcher");
    await sendSms("+491701234567", "private text");
    expect(output).toContain("sms_stub");
    expect(output).not.toContain("1701234567");
    expect(output).not.toContain("private text");
});
