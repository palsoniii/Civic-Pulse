import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Application } from "express";
import { signServiceToken, type ServiceName } from "@civicpulse/shared-middleware";

export interface TestResponse {
    status: number;
    /** Parsed JSON. Tests assert on its shape. */
    body: ReturnType<typeof JSON.parse>;
    headers: Headers;
}

/** Serves an app on a free port and returns a small JSON client for it. */
export async function serve(app: Application) {
    const server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    return {
        base,
        close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
        async call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<TestResponse> {
            const res = await fetch(base + path, {
                method,
                headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await res.text();
            return { status: res.status, headers: res.headers, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
        },
    };
}

/** Headers a trusted service sends on behalf of a user. */
export function as(user: { id: string; role: string }, caller: ServiceName = "gateway"): Record<string, string> {
    return { "x-internal-service": signServiceToken(caller), "x-user-id": user.id, "x-user-role": user.role };
}
