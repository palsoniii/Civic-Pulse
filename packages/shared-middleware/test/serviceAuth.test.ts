import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { describe, expect, it, vi } from "vitest";
import { requireService, signServiceToken } from "../src";

const run = (token: string | undefined, ...callers: ["gateway"] | ["gateway", "admin-service"]) => {
    const next = vi.fn();
    requireService(...callers)({ headers: { "x-internal-service": token } } as unknown as Request, {} as Response, next);
    return next.mock.calls[0][0]?.code ?? "ok";
};
const secret = process.env.INTERNAL_AUTH_SECRET!;

describe("service tokens (S-06)", () => {
    it("accepts a named caller", () => expect(run(signServiceToken("gateway"), "gateway")).toBe("ok"));
    it("rejects a genuine caller that is not allowed here", () => expect(run(signServiceToken("admin-service"), "gateway")).toBe("INTERNAL_ONLY"));
    it.each([
        ["missing", undefined],
        ["the old fixed string", "gateway"],
        ["signed with another secret", jwt.sign({}, "x".repeat(32), { issuer: "gateway", audience: "civicpulse-internal" })],
        ["a user token's audience", jwt.sign({}, secret, { issuer: "gateway" })],
        ["expired", jwt.sign({}, secret, { issuer: "gateway", audience: "civicpulse-internal", expiresIn: -60 })],
        ["unsigned", jwt.sign({}, "", { algorithm: "none", issuer: "gateway", audience: "civicpulse-internal" })],
    ])("rejects a token that is %s", (_name, token) => expect(run(token, "gateway")).toBe("INTERNAL_ONLY"));
});
