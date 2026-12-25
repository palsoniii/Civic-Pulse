import { createLogger } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";

const redis = createRedisClient();
const logger = createLogger("complaint-service:cache");

const VERSION_KEY = "complaints:version";
const TTL_SECONDS = 60;

/**
 * Returns `load()`, cached. The key holds a version that every write raises. It is read before the database,
 * so a slow reader can only store old data under an old version, where nobody looks.
 * Without Redis this goes straight to the database.
 */
export async function cached<T>(name: string, load: () => Promise<T>): Promise<T> {
    let key: string;
    try {
        key = `complaints:v${(await redis.get(VERSION_KEY)) ?? 0}:${name}`;
        const hit = await redis.get(key);
        if (hit) return JSON.parse(hit) as T;
    } catch (err) {
        logger.warn("cache_unavailable", { err: String(err) });
        return load();
    }

    const value = await load();
    if (value !== null) {
        redis.set(key, JSON.stringify(value), "EX", TTL_SECONDS).catch((err) => {
            logger.warn("cache_unavailable", { err: String(err) });
        });
    }
    return value;
}

/** Call after every committed write. */
export async function invalidateComplaints(): Promise<void> {
    try {
        await redis.incr(VERSION_KEY);
    } catch (err) {
        logger.warn("cache_not_invalidated", { err: String(err), stale_for_seconds: TTL_SECONDS });
    }
}
