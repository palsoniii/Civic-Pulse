import { traceHeaders } from "@civicpulse/shared-middleware";
import type { AppEvent, StatusChangedPayload, UserContactPayload } from "@civicpulse/shared-types";
import type { Prisma } from "../prisma/client";
import { messageFor } from "./messages";
import { getPreferences } from "./preference.service";

// Both run once per event, in one transaction. Email and SMS are only queued here and sent by the delivery
// worker, so a mail server that is down never makes an event run again.

export async function handleComplaintEvent(event: AppEvent, tx: Prisma.TransactionClient): Promise<void> {
    const userId = event.payload.reporter_id;
    if (typeof userId !== "string") return;

    const { event_type: eventType } = event;
    const log = { userId, eventType, payload: JSON.stringify(event.payload) };
    const queued = { ...log, status: "PENDING", nextAttemptAt: new Date(), ...traceHeaders() };
    const preferences = await getPreferences(userId);

    const rows: Prisma.NotificationLogCreateManyInput[] = [{ ...log, channel: "IN_APP", status: "SENT" }];
    if (preferences.emailEnabled && messageFor(eventType, event.payload)) rows.push({ ...queued, channel: "EMAIL" });

    const resolved = eventType === "complaint.status_changed"
        && (event.payload as unknown as StatusChangedPayload).to_status === "RESOLVED";
    if (preferences.smsEnabled && resolved) rows.push({ ...queued, channel: "SMS" });

    await tx.notificationLog.createMany({ data: rows });
}

export async function handleUserEvent(event: AppEvent, tx: Prisma.TransactionClient): Promise<void> {
    if (event.event_type !== "user.registered" && event.event_type !== "user.updated") return;

    const { user_id: userId, email, phone = null } = event.payload as unknown as UserContactPayload;
    // An older event that arrives late changes nothing
    await tx.$executeRaw`
        INSERT INTO "Contact" ("userId", email, phone, "updatedAt")
        VALUES (${userId}, ${email}, ${phone}, ${new Date(event.timestamp)})
        ON CONFLICT ("userId") DO UPDATE
        SET email = EXCLUDED.email, phone = EXCLUDED.phone, "updatedAt" = EXCLUDED."updatedAt"
        WHERE "Contact"."updatedAt" < EXCLUDED."updatedAt"`;

    if (event.event_type === "user.registered") {
        await tx.notificationLog.create({
            data: {
                userId,
                eventType: event.event_type,
                channel: "EMAIL",
                payload: JSON.stringify({ user_id: userId }),
                status: "PENDING",
                nextAttemptAt: new Date(),
                ...traceHeaders(),
            },
        });
    }
}
