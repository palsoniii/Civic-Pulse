import { expect, it } from "vitest";
import { bearer, startGateway } from "../../../test-support/gateway";

it("gives up on a service that never answers (R-08)", async () => {
    const gw = await startGateway(() => 0, { UPSTREAM_TIMEOUT_MS: "300" });
    const start = Date.now();
    expect((await gw.call("GET", "/api/v1/complaints", bearer("u1"))).status).toBe(503);
    expect(Date.now() - start).toBeLessThan(2000);
    await gw.close();
});
