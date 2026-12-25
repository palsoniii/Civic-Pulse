import type { AppEvent, ComplaintCreatedPayload, StatusChangedPayload } from "@civicpulse/shared-types";
import type { Prisma } from "../prisma/client";

/**
 * Applies a complaint event to the local ComplaintView read model.
 * Safe to replay and to receive out of order: creates are upserts, a status change only applies when it is
 * newer than the row's last applied change, and one that arrives before its complaint is retried later.
 */
export async function applyComplaintEvent(event: AppEvent, tx: Prisma.TransactionClient): Promise<void> {
    const eventTime = new Date(event.timestamp);

    switch (event.event_type) {
        case "complaint.created": {
            const payload = event.payload as unknown as ComplaintCreatedPayload;
            await tx.complaintView.upsert({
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
            if (!(await tx.complaintView.findUnique({ where: { id: payload.complaint_id } }))) {
                throw new Error(`complaint ${payload.complaint_id} is not in the view yet`);
            }
            await tx.complaintView.updateMany({
                where: { id: payload.complaint_id, updatedAt: { lt: eventTime } },
                data: { status: payload.to_status, updatedAt: eventTime },
            });
            return;
        }

        default:
            return;
    }
}
