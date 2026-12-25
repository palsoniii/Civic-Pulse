import type { Request, Response, NextFunction } from "express";

/** Only the gateway may set these. Anything a client sends under these names is a spoof. */
const TRUSTED_HEADER = /^x-(user|token|internal)-/;

export function stripTrustedHeaders(req: Request, _res: Response, next: NextFunction): void {
    for (const name of Object.keys(req.headers)) {
        if (TRUSTED_HEADER.test(name)) delete req.headers[name];
    }
    next();
}
