import { startOutbox, type Worker } from "@civicpulse/shared-redis";
import { prisma } from "./prisma/client";

export function startWorkers(): Worker[] {
    return [startOutbox(prisma, "user:events")];
}
