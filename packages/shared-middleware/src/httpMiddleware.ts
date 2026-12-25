import { Request, Response, NextFunction, RequestHandler, ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { context, isSpanContextValid, SpanKind, trace } from "@opentelemetry/api";
import { ZodError } from "zod";
import { Logger } from "winston";
import { AppError } from "./AppError";
import { createLogger } from "./logger";
import { requestDuration } from "./metrics";
import { failSpan, startRequestSpan } from "./tracing";

const errors = createLogger("http");

// Augment Express Request
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Sent back as X-Trace-Id */
      traceId?: string;
      /** The route for metrics and traces, where Express itself does not know it: the gateway only forwards */
      routePattern?: string;
    }
  }
}

const ROUTE_HEADER = "x-route";

/** "/api/v1/complaints/:id". Never the real path: it holds ids, and there is no end to them. */
function routeOf(req: Request): string {
  if (req.routePattern) return req.routePattern;
  const pattern: unknown = req.route?.path;
  if (typeof pattern !== "string") return "unmatched";
  // Every router sits at /api/v1/<name>. req.baseUrl has that too, but Express clears it on errors
  const mount = req.originalUrl.split(/[/?]/, 4).join("/").toLowerCase();
  return (mount + pattern).replace(/\/$/, "");
}

/** For the gateway: the service that answered knows the route. Takes the header away from the client's answer. */
export function takeRoute(req: Request, headers: Record<string, string | string[] | undefined>): void {
  const route = headers[ROUTE_HEADER];
  if (typeof route === "string") req.routePattern = route;
  delete headers[ROUTE_HEADER];
}

/** Logs, measures and traces every request. Place it first, so that refused requests count as well. */
export function requestLogger(logger: Logger): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const startMs = performance.now();
    const span = startRequestSpan(req.headers, SpanKind.SERVER);
    const spanContext = span.spanContext();
    const traceId = isSpanContextValid(spanContext) ? spanContext.traceId : randomUUID();

    // A client may send an id of its own. It gets that back, and the log line has both
    const sent = req.headers["x-trace-id"];
    req.traceId = typeof sent === "string" ? sent : traceId;
    req.headers["x-trace-id"] = req.traceId;
    res.setHeader("X-Trace-Id", req.traceId);

    if (req.headers["x-internal-service"]) {
      const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
      res.writeHead = (...args: unknown[]) => {
        res.setHeader(ROUTE_HEADER, routeOf(req));
        return writeHead(...args);
      };
    }

    // Not "finish": that never comes when the client gives up on a slow answer
    res.on("close", () => {
      const status = res.writableFinished ? res.statusCode : 499;
      const durationMs = performance.now() - startMs;
      const route = routeOf(req);
      logger.log({
        level: "info",
        message: "http_request",
        trace_id: traceId,
        ...(req.traceId === traceId ? {} : { request_id: req.traceId }),
        user_id: req.headers["x-user-id"] ?? null,
        method: req.method,
        path: req.path,
        status_code: status,
        duration_ms: Math.round(durationMs),
      });
      requestDuration.observe({ method: req.method, route, status }, durationMs / 1000);
      span.updateName(`${req.method} ${route}`);
      span.setAttributes({ "http.request.method": req.method, "http.route": route, "http.response.status_code": status });
      if (status >= 500) failSpan(span);
      span.end();
    });

    context.with(trace.setSpan(context.active(), span), next);
  };
}

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  _req: Request,
  res: Response,
   
  _next: NextFunction
): void => {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
    return;
  }

  if (err instanceof ZodError) {
    const details: Record<string, string[]> = {};
    for (const issue of err.issues) {
      const field = issue.path.join(".") || "_root";
      if (!details[field]) details[field] = [];
      details[field].push(issue.message);
    }
    res.status(400).json({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details,
    });
    return;
  }

  // Two parallel requests can both pass an "already exists" check; the database refuses the second
  if ((err as { code?: unknown } | null)?.code === "P2002") {
    res.status(409).json({ error: "Already exists", code: "CONFLICT" });
    return;
  }

  // Errors from express.json(): malformed or too large
  const { type, status } = (err ?? {}) as { type?: unknown; status?: unknown };
  if (typeof type === "string" && typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: "Invalid request body", code: "INVALID_BODY" });
    return;
  }

  // Fallthrough — unhandled error
  // Not the whole object: HTTP client errors carry request headers and bodies
  errors.error("unhandled_error", { err: err instanceof Error ? err.stack : String(err) });
  res.status(500).json({
    error: "Internal server error",
    code: "INTERNAL_ERROR",
  });
};
