import type { Request, Response, NextFunction } from "express";

/**
 * Only the gateway may set these. Anything a client sends under these names is a spoof. The last three belong to
 * tracing: clients could join traces of others, or have all their requests recorded.
 */
const TRUSTED_HEADER = /^(x-(user|token|internal)-|traceparent$|tracestate$|baggage$)/;

export function stripTrustedHeaders(req: Request, _res: Response, next: NextFunction): void {
    for (const name of Object.keys(req.headers)) {
        if (TRUSTED_HEADER.test(name)) delete req.headers[name];
    }
    next();
}
