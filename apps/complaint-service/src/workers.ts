import { startEventHandler, startOutbox, type Worker } from "@civicpulse/shared-redis";
import { invalidateComplaints } from "./cache/complaint.cache";
import { linkMedia } from "./events/media.consumer";
import { prisma } from "./prisma/client";

export function startWorkers(): Worker[] {
    return [
        startOutbox(prisma, "complaints:events"),
        startEventHandler({
            db: prisma, stream: "media:events", group: "media-link-group", effect: linkMedia,
            afterCommit: invalidateComplaints, // a new photo shows at once
        }),
    ];
}
