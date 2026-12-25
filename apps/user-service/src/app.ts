import express from "express";
import cookieParser from "cookie-parser";
import { requestLogger, errorHandler, requireService } from "@civicpulse/shared-middleware";
import { createLogger } from "@civicpulse/shared-middleware";
import authRoutes from "./routes/auth.routes";
import profileRoutes from "./routes/profile.routes";

export function buildApp(): express.Application {
    const app = express();
    const logger = createLogger("user-service");

    // ── Middleware ────────────────────────────────
    app.use(requestLogger(logger));
    app.use(express.json());
    app.use(cookieParser());

    // ── Routes ────────────────────────────────────
    app.use("/api/v1/users", requireService("gateway"));
    app.use("/api/v1/users", authRoutes);
    app.use("/api/v1/users", profileRoutes);

    // ── Error Handler ─────────────────────────────
    app.use(errorHandler);

    return app;
}
