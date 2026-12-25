import express from "express";
import { createLogger, errorHandler, requestLogger } from "@civicpulse/shared-middleware";
import mediaRoutes from "./routes/media.routes";

const logger = createLogger("media-service");

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.use("/api/v1/media", mediaRoutes);

    app.use(errorHandler);

    return app;
}
