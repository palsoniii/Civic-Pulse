import express from "express";
import { requestLogger, errorHandler, createLogger, readiness } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";
import { prisma } from "./prisma/client";
import adminRoutes from "./routes/admin.routes";

const logger = createLogger("admin-service");
const ready = readiness(logger, () => prisma.$queryRaw`SELECT 1`, () => createRedisClient().ping());

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.get("/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/ready", ready);

    app.get("/api/v1/admin/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/api/v1/admin/ready", ready);

    app.use("/api/v1/admin", adminRoutes);
    app.use(errorHandler);

    return app;
}
