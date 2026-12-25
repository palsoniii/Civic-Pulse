import http from "node:http";
import express, { type Application } from "express";
import type { Logger } from "winston";
import { createLogger } from "./logger";
import { serveMetrics } from "./metrics";
import { startTracing } from "./tracing";
import { withTimeout } from "./withTimeout";

type Check = () => PromiseLike<unknown>;

export interface ServiceConfig {
  name: string;
  port: number;
  buildApp: () => Application;
  /** Consumers, outbox and other background work. Leave out for a service that has none. */
  startWorkers?: () => Array<{ stop(): Promise<void> }>;
  /** What this service itself needs. Never another service: one outage would then take down all of them. */
  checks: Check[];
  /** Closes databases and Redis, after everything that uses them has stopped */
  close: () => Promise<unknown>;
}

/** /livez: the process runs. /readyz: it can do its work, and is not shutting down. */
export function healthRoutes(logger: Logger, checks: Check[], isStopping: () => boolean = () => false): Application {
  const app = express();
  app.disable("x-powered-by");
  app.get("/livez", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });
  app.get("/readyz", async (_req, res) => {
    if (isStopping()) {
      res.status(503).json({ status: "stopping" });
      return;
    }
    try {
      await Promise.all(checks.map(withTimeout));
      res.status(200).json({ status: "ok" });
    } catch (err) {
      logger.error("not_ready", { err });
      res.status(503).json({ status: "error" });
    }
  });
  return app;
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return value;
}

/**
 * Runs a service until SIGTERM or SIGINT, then stops it without dropping work.
 *
 * RUN_MODE=api serves requests, worker runs the background work, both (default) does both. A worker still
 * answers /livez and /readyz. With METRICS_PORT set, metrics are served there.
 */
export function runService({ name, port, buildApp, startWorkers, checks, close }: ServiceConfig): void {
  const logger = createLogger(name);
  const mode = process.env.RUN_MODE || "both";
  if (!["api", "worker", "both"].includes(mode)) throw new Error(`RUN_MODE must be api, worker or both, not "${mode}"`);
  /** Time for a load balancer to notice that /readyz fails, before connections are refused */
  const drainMs = positiveInt("SHUTDOWN_DRAIN_MS", 2000);
  /** Whatever still runs after this is cut off. Keep it below the platform's own kill timeout. */
  const deadlineMs = positiveInt("SHUTDOWN_DEADLINE_MS", 15_000);

  const version = process.env.APP_VERSION || "dev";
  const flushTraces = startTracing({ "service.name": name, "service.version": version, "run_mode": mode });
  const metricsPort = positiveInt("METRICS_PORT", 0);
  if (metricsPort) serveMetrics(metricsPort, { service: name, run_mode: mode, version }, logger);

  let stopping = false;
  const app = express();
  app.disable("x-powered-by");
  app.use(healthRoutes(logger, checks, () => stopping));
  if (mode !== "worker" || !startWorkers) app.use(buildApp());

  const server = http.createServer((req, res) => {
    if (stopping) res.setHeader("Connection", "close");
    app(req, res);
  });
  const workers = mode === "api" ? [] : startWorkers?.() ?? [];
  server.listen(port, () => logger.info("started", { port, mode, workers: workers.length }));
  server.on("error", (err) => {
    logger.error("cannot_listen", { err });
    process.exit(1);
  });

  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info("stopping", { signal });
    setTimeout(() => {
      logger.error("shutdown_deadline_reached", { deadline_ms: deadlineMs });
      process.exit(1);
    }, deadlineMs).unref();

    try {
      const closeServer = async (): Promise<void> => {
        await new Promise((resolve) => { setTimeout(resolve, drainMs); });
        // Kept-alive connections only end once they are idle
        const idle = setInterval(() => server.closeIdleConnections(), 100);
        await new Promise((resolve) => { server.close(resolve); });
        clearInterval(idle);
      };
      await Promise.all([closeServer(), ...workers.map((worker) => worker.stop())]);
      await close();
      await flushTraces();
      logger.info("stopped");
      process.exit(0);
    } catch (err) {
      logger.error("shutdown_failed", { err });
      process.exit(1);
    }
  };
  process.on("SIGTERM", (signal) => void stop(signal));
  process.on("SIGINT", (signal) => void stop(signal));
}
