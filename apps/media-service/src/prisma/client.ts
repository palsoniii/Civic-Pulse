import { PrismaClient } from "../../generated/client";

export const prisma = new PrismaClient({
    log: ["warn", "error"],
    // A photo is read, drawn and saved inside one transaction
    transactionOptions: { maxWait: 10_000, timeout: 60_000 },
});

export * from "../../generated/client";
