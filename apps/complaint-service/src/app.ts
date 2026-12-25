import express from "express";
import cookieParser from "cookie-parser";
import { requestLogger, errorHandler, readiness } from "@civicpulse/shared-middleware";
import { createLogger } from "@civicpulse/shared-middleware";
import { prisma } from "./prisma/client";
import { createRedisClient } from "@civicpulse/shared-redis";
import complaintRoutes from "./routes/complaint.routes";

const logger = createLogger("complaint-service");
const ready = readiness(logger, () => prisma.$queryRaw`SELECT 1`, () => createRedisClient().ping());

export function buildApp(): express.Application {
    const app = express();

    // ── Core middleware ─────────────────────────────────────────────────────────
    app.use(express.json());
    app.use(cookieParser());
    app.use(requestLogger(logger));

    // ── Health endpoints (no service token — used by gateway & Docker) ──────────
    app.get("/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/api/v1/complaints/health", (_req, res) => {
        res.status(200).json({ status: "ok" });
    });

    app.get("/api/v1/complaints/ready", ready);

    // ── Routes (a service token is required inside the router) ────
    app.use("/api/v1/complaints", complaintRoutes);

    // ── Global error handler ────────────────────────────────────────────────────
    app.use(errorHandler);

    return app;
}
