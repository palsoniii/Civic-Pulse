import { env } from "./config/env"; // first: exits on invalid settings
import { runService } from "@civicpulse/shared-middleware";
import { closeRedis, createRedisClient, watchOutbox } from "@civicpulse/shared-redis";
import { buildApp } from "./app";
import { prisma } from "./prisma/client";
import { startWorkers } from "./workers";

watchOutbox(prisma, "complaints:events");
runService({
    name: "complaint-service",
    port: Number(env.PORT),
    buildApp,
    startWorkers,
    checks: [() => prisma.$queryRaw`SELECT 1`, () => createRedisClient().ping()],
    close: async () => {
        closeRedis();
        await prisma.$disconnect();
    },
});
