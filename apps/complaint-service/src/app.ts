import express from "express";
import cookieParser from "cookie-parser";
import { requestLogger, errorHandler } from "@civicpulse/shared-middleware";
import { createLogger } from "@civicpulse/shared-middleware";
import complaintRoutes from "./routes/complaint.routes";

const logger = createLogger("complaint-service");

export function buildApp(): express.Application {
    const app = express();

    // ── Core middleware ─────────────────────────────────────────────────────────
    app.use(express.json());
    app.use(cookieParser());
    app.use(requestLogger(logger));

    // ── Routes (a service token is required inside the router) ────
    app.use("/api/v1/complaints", complaintRoutes);

    // ── Global error handler ────────────────────────────────────────────────────
    app.use(errorHandler);

    return app;
}
