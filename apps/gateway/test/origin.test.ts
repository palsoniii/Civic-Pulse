import { afterAll, beforeAll, expect, it } from "vitest";
import { bearer, startGateway } from "../../../test-support/gateway";

let gw: Awaited<ReturnType<typeof startGateway>>;
beforeAll(async () => { gw = await startGateway(() => 200, { ALLOWED_ORIGINS: "http://allowed.test" }); });
afterAll(() => gw.close());

const from = (origin: string) => gw.call("GET", "/api/v1/complaints", { ...bearer("origin-user"), origin }).then((r) => r.status);

it("accepts our own web app on whatever address it is served, and nobody else (O-03)", async () => {
    expect(await from(gw.base)).toBe(200);
    expect(await from("http://allowed.test")).toBe(200);
    expect(await from("http://evil.test")).toBe(403);
    expect(await from("null")).toBe(403);
});
