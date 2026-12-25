import { startEventHandler, startLoop, type Worker } from "@civicpulse/shared-redis";
import { prisma } from "./prisma/client";
import { deliverNext } from "./services/delivery.service";
import { handleComplaintEvent, handleUserEvent } from "./services/event.service";

export function startWorkers(): Worker[] {
    return [
        startEventHandler({ db: prisma, stream: "complaints:events", group: "notification-group", effect: handleComplaintEvent }),
        startEventHandler({ db: prisma, stream: "user:events", group: "notification-user-group", effect: handleUserEvent }),
        startLoop("notification delivery", 1000, deliverNext),
    ];
}
