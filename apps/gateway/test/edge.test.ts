import { afterAll, beforeAll, expect, it } from "vitest";
import type { Request, Response } from "express";
import { requireService } from "@civicpulse/shared-middleware";
import { bearer, startGateway } from "../../../test-support/gateway";

let gw: Awaited<ReturnType<typeof startGateway>>;
beforeAll(async () => { gw = await startGateway(); });
afterAll(() => gw.close());

const spoofed = {
    "x-user-id": "victim", "x-user-role": "SUPERADMIN", "x-user-email": "v@x", "x-user-anything": "1",
    "x-token-jti": "j", "x-token-exp": "9", "x-internal-service": "gateway", "x-internal-other": "1",
};
const isSigned = (headers: object) => {
    let error: unknown = "not called";
    requireService("gateway")({ headers } as Request, {} as Response, (e) => { error = e; });
    return error === undefined;
};

it("drops spoofed identity headers on public routes and signs the request (S-06)", async () => {
    await gw.call("POST", "/api/v1/users/login", spoofed, { email: "a@b.co", password: "x" });
    const { headers } = gw.seen.at(-1)!;
    expect(Object.keys(headers).filter((h) => /^x-(user|token|internal)-/.test(h))).toEqual(["x-internal-service"]);
    expect(isSigned(headers)).toBe(true);
});

it("replaces spoofed identity headers with the token's identity", async () => {
    await gw.call("GET", "/api/v1/complaints", { ...spoofed, ...bearer("real-user") });
    const { headers } = gw.seen.at(-1)!;
    expect(headers).toMatchObject({ "x-user-id": "real-user", "x-user-role": "CITIZEN" });
    expect(headers).not.toHaveProperty("x-user-anything");
    expect(headers).not.toHaveProperty("authorization");
    expect(isSigned(headers)).toBe(true);
});
