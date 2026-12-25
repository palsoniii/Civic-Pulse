import "./config/env";
import { createLogger } from "@civicpulse/shared-middleware";
import { buildApp } from "./app";
import { env } from "./config/env";
import { prisma } from "./prisma/client";
import { startWorkers } from "./workers";

const logger = createLogger("notification-service");

async function main(): Promise<void> {
    const app = buildApp();
    const port = Number(env.PORT);

    startWorkers();
    const server = app.listen(port, () => {
        logger.info("Notification service started", { port });
    });

    const shutdown = async (signal: string): Promise<void> => {
        logger.info("Shutting down notification service", { signal });
        server.close(async () => {
            await prisma.$disconnect();
            process.exit(0);
        });
    };

    process.once("SIGINT", () => {
        void shutdown("SIGINT");
    });
    process.once("SIGTERM", () => {
        void shutdown("SIGTERM");
    });
}

main().catch((error) => {
    logger.error("Notification service failed to start", { err: String(error) });
    process.exit(1);
});
