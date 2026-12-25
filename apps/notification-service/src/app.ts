import express from "express";
import { createLogger, requestLogger, errorHandler } from "@civicpulse/shared-middleware";
import notificationRoutes from "./routes/notification.routes";

const logger = createLogger("notification-service");

export function buildApp(): express.Application {
    const app = express();

    app.use(requestLogger(logger));
    app.use(express.json());

    app.use("/api/v1/notifications", notificationRoutes);
    app.use(errorHandler);

    return app;
}
