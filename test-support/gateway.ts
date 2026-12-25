import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { serve } from "./http";

export interface Seen { url: string; headers: http.IncomingHttpHeaders }

/** Starts the gateway in front of a stub upstream that records what it receives. */
export async function startGateway(reply: () => number = () => 200) {
    const seen: Seen[] = [];
    const upstream = http.createServer((req, res) => {
        seen.push({ url: req.url!, headers: req.headers });
        req.resume();
        res.writeHead(reply(), { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((resolve) => { upstream.listen(0, "127.0.0.1", resolve); });
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    for (const name of ["USER", "COMPLAINT", "ADMIN", "NOTIFICATION", "MEDIA"]) process.env[`${name}_SERVICE_URL`] = url;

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
