import { createConsumerGroup, startConsumer, startReclaimer } from "@civicpulse/shared-redis";
import { createLogger } from "@civicpulse/shared-middleware";
import type { AppEvent, ComplaintCreatedPayload, StatusChangedPayload } from "@civicpulse/shared-types";
import { prisma } from "../prisma/client";

const logger = createLogger("admin-complaint-projection");

const STREAM = "complaints:events";
const GROUP = "admin-projection-group";

/**
 * Applies a complaint event to the local ComplaintView read model.
 * Safe to replay: creates are upserts, and status changes only apply
 * when the event is newer than the row's last applied change.
 */
export async function applyComplaintEvent(event: AppEvent): Promise<void> {
    const eventTime = new Date(event.timestamp);

    switch (event.event_type) {
        case "complaint.created": {
            const payload = event.payload as unknown as ComplaintCreatedPayload;
            await prisma.complaintView.upsert({
                where: { id: payload.complaint_id },
                create: {
                    id: payload.complaint_id,
                    reporterId: payload.reporter_id,
                    category: payload.category,
                    priority: payload.priority,
                    status: payload.status,
                    createdAt: eventTime,
                    updatedAt: eventTime,
                },
                update: {},
            });
            return;
        }

        case "complaint.status_changed": {
            const payload = event.payload as unknown as StatusChangedPayload;
            const { count } = await prisma.complaintView.updateMany({
                where: { id: payload.complaint_id, updatedAt: { lt: eventTime } },
                data: { status: payload.to_status, updatedAt: eventTime },
            });

            if (count === 0) {
                logger.warn("complaint_view_status_skipped", {
                    complaint_id: payload.complaint_id,
                    event_id: event.event_id,
                    reason: "row missing or event older than last applied change",
                });
            }
            return;
        }

        default:
            return;
    }
}

export async function startComplaintProjection(): Promise<void> {
    await createConsumerGroup(STREAM, GROUP);

    startConsumer({
        stream: STREAM,
        group: GROUP,
        consumer: `admin-projection-${process.env.POD_ID ?? "1"}`,
        handler: applyComplaintEvent,
    });

    startReclaimer(STREAM, GROUP, `admin-projection-reclaimer-${process.env.POD_ID ?? "1"}`);

    logger.info("Complaint projection consumer started", { stream: STREAM, group: GROUP });
}
