import type { RequestHandler } from "express";
import type { Logger } from "winston";

/** Answers 200 when every check passes. Failures are logged, not shown to the caller. */
export function readiness(logger: Logger, ...checks: Array<() => PromiseLike<unknown>>): RequestHandler {
  return async (_req, res) => {
    try {
      await Promise.all(checks.map((check) => check()));
      res.status(200).json({ status: "ok" });
    } catch (err) {
      logger.error("not_ready", { err });
      res.status(503).json({ status: "error" });
    }
  };
}
