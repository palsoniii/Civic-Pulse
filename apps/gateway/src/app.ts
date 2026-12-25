import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { requestLogger, errorHandler, AppError } from "@civicpulse/shared-middleware";
import { createLogger } from "@civicpulse/shared-middleware";
import { env } from "./config/env";
import { traceIdMiddleware } from "./middleware/traceId.middleware";
import { stripTrustedHeaders } from "./middleware/stripTrustedHeaders.middleware";
import usersRouter from "./routes/users.routes";
import complaintsRouter from "./routes/complaints.routes";
import adminRouter from "./routes/admin.routes";
import notificationsRouter from "./routes/notifications.routes";
import mediaRouter from "./routes/media.routes";

const logger = createLogger("gateway");

export function buildApp(): express.Application {
    const app = express();

    // Rate limits use req.ip. Trusting more proxies than exist lets clients fake their address.
    app.set("trust proxy", env.TRUST_PROXY);
    app.use(helmet());
    app.use(stripTrustedHeaders);

    // ── CORS ─────────────────────────────────────────────────────────────────────
    const allowedOrigins = env.ALLOWED_ORIGINS.split(",").map((o) => o.trim());
    app.use(
        cors((req, callback) => {
            const { origin, host } = req.headers;
            // No origin: curl, Postman, other servers. Same host: our own web app, wherever it is deployed
            if (!origin || allowedOrigins.includes(origin) || (URL.canParse(origin) && new URL(origin).host === host)) {
                callback(null, {
                    origin: true,
                    credentials: true, // required for cookie-based refresh token
                    allowedHeaders: ["Content-Type", "Authorization"],
                    exposedHeaders: ["X-Trace-Id"],
                });
            } else {
                callback(new AppError(403, "Origin not allowed", "CORS_ORIGIN_DENIED"));
            }
        })
    );

    // ── Core middleware ───────────────────────────────────────────────────────────
    app.use(express.json());
    app.use(cookieParser());
    app.use(traceIdMiddleware);
    app.use(requestLogger(logger));

    // ── Route groups ──────────────────────────────────────────────────────────────
    app.use("/api/v1/users", usersRouter);
    app.use("/api/v1/complaints", complaintsRouter);
    app.use("/api/v1/admin", adminRouter);
    app.use("/api/v1/notifications", notificationsRouter);
    app.use("/api/v1/media", mediaRouter);

    // ── Global error handler ──────────────────────────────────────────────────────
    app.use(errorHandler);

    return app;
}
