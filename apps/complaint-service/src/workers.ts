import { startEventHandler, startOutbox, type Worker } from "@civicpulse/shared-redis";
import { linkMedia } from "./events/media.consumer";
import { prisma } from "./prisma/client";

export function startWorkers(): Worker[] {
    return [
        startOutbox(prisma, "complaints:events"),
        startEventHandler({ db: prisma, stream: "media:events", group: "media-link-group", effect: linkMedia }),
    ];
}
