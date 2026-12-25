import net from "node:net";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { closeRedis, createRedisClient } from "../src";

it("never runs a command later that it reported as failed", async () => {
    const real = new URL(process.env.REDIS_URL!);
    const sockets = new Set<net.Socket>();
    let up = true;
    const proxy = net.createServer((socket) => {
        socket.on("error", () => undefined);
        if (!up) { socket.destroy(); return; }
        const upstream = net.connect(Number(real.port), real.hostname);
        upstream.on("error", () => undefined);
        socket.pipe(upstream).pipe(socket);
        sockets.add(socket);
    });
    await new Promise<void>((resolve) => { proxy.listen(0, "127.0.0.1", resolve); });
    const url = process.env.REDIS_URL;
    process.env.REDIS_URL = `redis://127.0.0.1:${(proxy.address() as AddressInfo).port}${real.pathname}`;
    const redis = createRedisClient();
    const key = `test:${randomUUID()}`;
    try {
        expect(await redis.incr(key)).toBe(1); // works right after creation, before the connection is up

        up = false;
        for (const socket of sockets) socket.destroy();
        const results = await Promise.allSettled([redis.incr(key), redis.incr(key), redis.incr(key)]);
        expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);

        up = true;
        await expect.poll(() => redis.ping().catch(() => "down"), { timeout: 10_000 }).toBe("PONG");
        expect(await redis.get(key)).toBe("1");
    } finally {
        closeRedis();
        proxy.close();
        process.env.REDIS_URL = url;
    }
});
