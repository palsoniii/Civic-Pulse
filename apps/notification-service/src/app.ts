import express from "express";
import { createLogger, requestLogger, errorHandler, readiness } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";
import { prisma } from "./prisma/client";
import notificationRoutes from "./routes/notification.routes";

const logger = createLogger("notification-service");
const ready = readiness(logger, () => prisma.$queryRaw`SELECT 1`, () => createRedisClient().ping());

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.get("/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/ready", ready);

    app.get("/api/v1/notifications/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/api/v1/notifications/ready", ready);

    app.use("/api/v1/notifications", notificationRoutes);
    app.use(errorHandler);

    return app;
}
