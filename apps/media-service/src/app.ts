import express from "express";
import { createLogger, errorHandler, requestLogger, readiness } from "@civicpulse/shared-middleware";
import { createRedisClient } from "@civicpulse/shared-redis";

const logger = createLogger("media-service");
const ready = readiness(logger, () => createRedisClient().ping());

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.get("/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/api/v1/media/ready", ready);

    app.all("/api/v1/media/*", (_req, res) => {
        res.status(501).json({
            error: "Media service is a placeholder in this workspace",
            code: "NOT_IMPLEMENTED",
        });
    });

    app.use(errorHandler);

    return app;
}
