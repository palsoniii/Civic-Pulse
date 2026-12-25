import { afterAll, beforeAll, expect, it } from "vitest";
import { bearer, startGateway } from "../../../test-support/gateway";

let gw: Awaited<ReturnType<typeof startGateway>>;
beforeAll(async () => { gw = await startGateway(() => 200, { ALLOWED_ORIGINS: "http://good.test" }); });
afterAll(() => gw.close());

it("sends security headers on its own and on proxied responses (S-16)", async () => {
    for (const res of [await gw.call("GET", "/nope"), await gw.call("GET", "/api/v1/complaints", bearer("h1"))]) {
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("content-security-policy")).toBeTruthy();
        expect(res.headers.get("x-powered-by")).toBeNull();
    }
});

it("answers 403 to an origin that is not allowed (S-17)", async () => {
    const res = await gw.call("GET", "/api/v1/complaints", { origin: "http://evil.test" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("CORS_ORIGIN_DENIED");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
});

it("still lets an allowed origin read responses with credentials", async () => {
    const res = await gw.call("GET", "/api/v1/complaints", { origin: "http://good.test", ...bearer("h2") });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://good.test");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
});
