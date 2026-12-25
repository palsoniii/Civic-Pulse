import { Writable } from "node:stream";
import winston from "winston";
import { expect, it } from "vitest";
import { createLogger } from "../src";

function logged(meta: object): string {
    let out = "";
    const stream = new Writable({ write(chunk, _enc, done) { out += chunk; done(); } });
    const logger = createLogger("test");
    logger.clear().add(new winston.transports.Stream({ stream }));
    logger.error("event", meta);
    return out;
}

it.each([
    ["top level", { password: "s3cret" }],
    ["nested", { a: { b: { tokenHash: "s3cret" } } }],
    ["arrays", { users: [{ passwordHash: "s3cret" }] }],
    ["cookies", { headers: { cookie: "refreshToken=s3cret", "Set-Cookie": ["refreshToken=s3cret"] } }],
    ["refresh and access tokens", { refreshToken: "s3cret", accessToken: "s3cret" }],
    ["any letter case", { Authorization: "Bearer s3cret" }],
    ["service tokens and secrets", { "x-internal-service": "s3cret", JWT_SECRET: "s3cret" }],
    ["contact details", { userEmail: "s3cret", phone: "s3cret" }],
])("scrubs secrets: %s (S-11)", (_name, meta) => {
    const out = logged(meta);
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("s3cret");
});

it("keeps ordinary fields, and the cause of an error", () => {
    const out = JSON.parse(logged({ user_id: "u1", list: [1, { ok: true }], err: new Error("boom") }));
    expect(out).toMatchObject({ level: "error", message: "event", service: "test", user_id: "u1", list: [1, { ok: true }] });
    expect(out.err).toContain("boom");
});
