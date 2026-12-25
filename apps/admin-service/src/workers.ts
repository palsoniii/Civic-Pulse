import { startEventHandler, startOutbox, type Worker } from "@civicpulse/shared-redis";
import { applyComplaintEvent } from "./events/complaint-projection";
import { prisma } from "./prisma/client";

const STREAM = "complaints:events";

export function startWorkers(): Worker[] {
    return [
        startOutbox(prisma, STREAM),
        startEventHandler({ db: prisma, stream: STREAM, group: "admin-projection-group", effect: applyComplaintEvent }),
    ];
}
