import { env } from "./config/env"; // first: exits on invalid settings
import { runService } from "@civicpulse/shared-middleware";
import { closeRedis, createRedisClient } from "@civicpulse/shared-redis";
import { buildApp } from "./app";

runService({
    name: "media-service",
    port: Number(env.PORT),
    buildApp,
    checks: [() => createRedisClient().ping()],
    close: async () => closeRedis(),
});
