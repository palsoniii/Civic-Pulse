import { startEventHandler, startLoop, startOutbox, type Worker } from "@civicpulse/shared-redis";
import { prisma } from "./prisma/client";
import { cleanUp, markFailed, processUpload } from "./services/upload.service";

export function startWorkers(): Worker[] {
    return [
        startOutbox(prisma, "media:events"),
        startEventHandler({
            db: prisma, stream: "media:events", group: "media-process-group", effect: processUpload, onGiveUp: markFailed,
            // One at a time keeps memory low. Someone is waiting, so this gives up after two and a half minutes
            batchSize: 1, retryBaseMs: 5000, maxAttempts: 6,
        }),
        startLoop("upload clean-up", 60_000, cleanUp),
    ];
}
