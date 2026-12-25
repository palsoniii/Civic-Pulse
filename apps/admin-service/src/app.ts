import express from "express";
import { requestLogger, errorHandler, createLogger } from "@civicpulse/shared-middleware";
import adminRoutes from "./routes/admin.routes";

const logger = createLogger("admin-service");

export function buildApp(): express.Application {
    const app = express();

    app.use(express.json());
    app.use(requestLogger(logger));

    app.use("/api/v1/admin", adminRoutes);
    app.use(errorHandler);

    return app;
}
