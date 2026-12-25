import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { vi } from "vitest";
import { serve } from "./http";

export interface Seen { url: string; headers: http.IncomingHttpHeaders }

/** Starts the gateway in front of a stub upstream that records what it receives. A reply of 0 never answers. */
export async function startGateway(reply: () => number = () => 200, env: Record<string, string> = {}) {
    const seen: Seen[] = [];
    const upstream = http.createServer((req, res) => {
        seen.push({ url: req.url!, headers: req.headers });
        req.resume();
        const status = reply();
        if (status) res.writeHead(status, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((resolve) => { upstream.listen(0, "127.0.0.1", resolve); });
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    for (const name of ["USER", "COMPLAINT", "ADMIN", "NOTIFICATION", "MEDIA"]) process.env[`${name}_SERVICE_URL`] = url;

    Object.assign(process.env, env);
    vi.resetModules(); // env and Redis connections are created on import
    const { buildApp } = await import("../apps/gateway/src/app");
    const gateway = await serve(buildApp());
    return {
        ...gateway,
        seen,
        close: async () => { await gateway.close(); upstream.close(); upstream.closeAllConnections(); },
    };
}

export const bearer = (id: string, role = "CITIZEN") => ({
    authorization: `Bearer ${jwt.sign({ sub: id, role, email: `${id}@test.local`, jti: `jti-${id}` }, process.env.JWT_SECRET!, { expiresIn: 60 })}`,
});

/** A server on the Redis port that never answers, or answers everything with an error. */
export async function brokenRedis(mode: "silent" | "error") {
    const server = net.createServer((socket) => {
        socket.on("error", () => undefined);
        socket.on("data", () => { if (mode === "error") socket.write("-ERR broken on purpose\r\n"); });
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    server.unref();
    return `redis://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
