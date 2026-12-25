import { expect, it } from "vitest";
import { bearer, brokenRedis, startGateway } from "../../../test-support/gateway";

// An unhandled rejection also fails this file, which is how the crash in R-01 shows up.
it.each([
    ["answers with errors", () => brokenRedis("error")],
    ["accepts connections but never answers", () => brokenRedis("silent")],
    ["is not running", async () => "redis://127.0.0.1:1"],
])("answers 503 quickly when Redis %s (S-09, R-01, R-02)", async (_name, redisUrl) => {
    const gw = await startGateway(() => 200, { REDIS_URL: await redisUrl() });
    const start = Date.now();
    const results = await Promise.all([
        gw.call("GET", "/ready"),
        gw.call("GET", "/api/v1/complaints", bearer("u1")),
        gw.call("POST", "/api/v1/users/login", {}, { email: "a@b.co", password: "x" }),
        gw.call("POST", "/api/v1/users/refresh"),
    ]);
    expect(results.map((r) => r.status)).toEqual([503, 503, 503, 503]);
    expect(results[0].body).toEqual({ status: "error" }); // no hostnames or error text (S-18)
    expect(Date.now() - start).toBeLessThan(3000);
    expect((await gw.call("GET", "/api/v1/complaints", { authorization: "Bearer junk" })).status).toBe(401);
    await gw.close();
});
