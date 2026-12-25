import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { AppError } from "./AppError";

export type ServiceName = "gateway" | "admin-service" | "complaint-service" | "media-service";

const AUDIENCE = "civicpulse-internal";

function secret(): string {
  const value = process.env.INTERNAL_AUTH_SECRET;
  if (!value) throw new Error("INTERNAL_AUTH_SECRET environment variable is not set");
  return value;
}

/** Short-lived token that proves which service is calling. Send it as `x-internal-service`. */
export function signServiceToken(caller: ServiceName): string {
  return jwt.sign({}, secret(), { algorithm: "HS256", issuer: caller, audience: AUDIENCE, expiresIn: 60 });
}

/** Only lets through requests signed by one of the named services. */
export function requireService(...callers: [ServiceName, ...ServiceName[]]): RequestHandler {
  return (req, _res, next) => {
    try {
      jwt.verify(String(req.headers["x-internal-service"] ?? ""), secret(), {
        algorithms: ["HS256"],
        audience: AUDIENCE,
        issuer: callers,
        clockTolerance: 5,
      });
    } catch {
      next(new AppError(403, "Forbidden: internal endpoint", "INTERNAL_ONLY"));
      return;
    }
    next();
  };
}
