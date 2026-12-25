import { PrismaClient } from "../../generated/client";

declare global {
    // eslint-disable-next-line no-var
    var __prisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
    global.__prisma ??
    new PrismaClient({
        log: process.env.LOG_LEVEL === "debug" ? ["query", "info", "warn", "error"] : ["warn", "error"],
    });

if (process.env.NODE_ENV !== "production") {
    global.__prisma = prisma;
}

export * from "../../generated/client";
