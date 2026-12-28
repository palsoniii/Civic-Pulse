import { createHash } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError, createLogger } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";
import { env } from "../config/env";

const logger = createLogger("gateway:ratelimit");
const redis = createRedisClient();

/**
 * Counts a request in a fixed window and returns [count, seconds left].
 * One script, so a crash can never leave a counter without an expiry.
 */
const HIT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

interface Limit {
    limit: number;
    windowSec: number;
    key: (req: Request) => string;
    /** Forget the count once a request succeeds */
    resetOnSuccess?: boolean;
}

/** Fails closed: without Redis we cannot check revoked tokens or stop password guessing. */
function rateLimit({ limit, windowSec, key, resetOnSuccess }: Limit): RequestHandler {
    const check = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const redisKey = `ratelimit:${key(req)}:${windowSec}`;
        let count: number;
        let ttl: number;
        try {
            [count, ttl] = (await redis.eval(HIT, 1, redisKey, windowSec)) as [number, number];
        } catch (err) {
            logger.error("rate_limit_unavailable", { err: String(err) });
            next(new AppError(503, "Service temporarily unavailable", "SERVICE_UNAVAILABLE"));
            return;
        }

        if (count > limit) {
            res.setHeader("Retry-After", ttl);
            next(new AppError(429, "Too many requests. Please try again later.", "RATE_LIMITED"));
            return;
        }

        if (resetOnSuccess) {
            res.on("finish", () => {
                if (res.statusCode !== 200) return;
                redis.del(redisKey).catch((err) => logger.error("rate_limit_reset_failed", { err: String(err) }));
            });
        }
        next();
    };
    return (req, res, next) => void check(req, res, next);
}

/** In the demo everyone uses the same accounts. There one visitor must not use up the limit of all others. */
const perVisitorInDemo = (key: string, req: Request): string => (env.DEMO_MODE ? `${key}:${req.ip}` : key);

/** For signed-in users. Place after authMiddleware. */
export const limitPerUser = rateLimit({
    limit: 100,
    windowSec: 60,
    key: (req) => perVisitorInDemo((req.headers["x-user-id"] as string | undefined) ?? req.ip ?? "unknown", req),
});

// shortcut: every IPv6 address counts separately, group them by /64 if abuse shows up
export const limitPerIp = (route: string, limit: number, windowSec: number): RequestHandler =>
    rateLimit({ limit, windowSec, key: (req) => `${route}-ip:${req.ip}` });

export const limitInTotal = (route: string, limit: number, windowSec: number): RequestHandler =>
    rateLimit({ limit, windowSec, key: () => `${route}-total` });

/** Stops guessing at one account from many addresses. The email is hashed so it is not stored in Redis. */
export const limitLoginPerAccount = rateLimit({
    limit: 10,
    windowSec: 15 * 60,
    resetOnSuccess: true,
    key: (req) => {
        const email = String(req.body?.email ?? "").trim().toLowerCase();
        return perVisitorInDemo(`login-account:${createHash("sha256").update(email).digest("hex")}`, req);
    },
});
