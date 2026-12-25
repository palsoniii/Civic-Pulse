import { createProxyMiddleware } from "http-proxy-middleware";
import { signServiceToken } from "@civicpulse/shared-middleware";
import type { ClientRequest, IncomingMessage, ServerResponse } from "http";

/** Longer than any request should take, shorter than the shutdown deadline. */
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 10_000);

export function createServiceProxy(target: string) {
    return createProxyMiddleware({
        target,
        changeOrigin: true,
        proxyTimeout: UPSTREAM_TIMEOUT_MS,
        pathRewrite: (_path, req) => (req as IncomingMessage & { originalUrl?: string }).originalUrl ?? _path,
        on: {
            proxyReq: (proxyReq: ClientRequest, req: IncomingMessage) => {
                proxyReq.setHeader("x-internal-service", signServiceToken("gateway"));

                const traceId = req.headers["x-trace-id"];
                if (traceId) {
                    proxyReq.setHeader("X-Trace-Id", traceId as string);
                }

                 const requestWithBody = req as IncomingMessage & { body?: unknown };
                 const contentType = req.headers["content-type"];
                 if (
                     requestWithBody.body &&
                     typeof contentType === "string" &&
                     contentType.includes("application/json")
                 ) {
                     const bodyData = JSON.stringify(requestWithBody.body);
                     proxyReq.setHeader("Content-Type", "application/json");
                     proxyReq.setHeader("Content-Length", Buffer.byteLength(bodyData));
                     proxyReq.write(bodyData);
                 }
            },
            proxyRes: (proxyRes: IncomingMessage) => {
                delete proxyRes.headers["x-powered-by"];
            },
            error: (_error, req, res) => {
                const response = res as ServerResponse;
                const traceId = req.headers["x-trace-id"];

                if (!response.headersSent) {
                    response.statusCode = 503;
                    response.setHeader("Content-Type", "application/json");
                }

                response.end(
                    JSON.stringify({
                        error: "Upstream service unavailable",
                        code: "SERVICE_UNAVAILABLE",
                        traceId: typeof traceId === "string" ? traceId : undefined,
                    })
                );
            },
        },
    });
}
