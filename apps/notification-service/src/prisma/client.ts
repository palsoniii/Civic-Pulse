import { PrismaClient } from "../../generated/client";

declare global {
     
    var __notificationPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
    global.__notificationPrisma ??
    new PrismaClient({
        log: process.env.LOG_LEVEL === "debug" ? ["query", "info", "warn", "error"] : ["warn", "error"],
    });

if (process.env.NODE_ENV !== "production") {
    global.__notificationPrisma = prisma;
}

export * from "../../generated/client";
