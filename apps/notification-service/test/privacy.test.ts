import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sendMail = vi.hoisted(() => vi.fn());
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
    const { sendWelcomeEmail } = await import("../src/dispatchers/email.dispatcher");
    sendMail.mockRejectedValue(new Error("550 rejected <person@example.com>"));
    await sendWelcomeEmail({ user_id: "u1", email: "person@example.com" } as never);
    expect(output).toContain("Email delivery failed");
    expect(output).toContain("550 rejected");
    expect(output).not.toContain("ethereal-");
    expect(output).not.toContain("person@example.com");
});

it("does not log phone numbers or message text (S-10)", async () => {
    const { sendSms } = await import("../src/dispatchers/sms.dispatcher");
    await sendSms("+491701234567", "private text");
    expect(output).toContain("SMS");
    expect(output).not.toContain("1701234567");
    expect(output).not.toContain("private text");
});
