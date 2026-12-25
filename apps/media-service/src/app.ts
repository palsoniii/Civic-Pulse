import express from "express";
import { createLogger, errorHandler, requestLogger } from "@civicpulse/shared-middleware";

const logger = createLogger("media-service");

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.all("/api/v1/media/*", (_req, res) => {
        res.status(501).json({
            error: "Media service is a placeholder in this workspace",
            code: "NOT_IMPLEMENTED",
        });
    });

    app.use(errorHandler);

    return app;
}
