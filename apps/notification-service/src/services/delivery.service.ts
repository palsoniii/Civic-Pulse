import { createLogger, failSpan, SpanKind, withSpan, type Span } from "@civicpulse/shared-middleware";
import { prisma, type NotificationLog } from "../prisma/client";
import { sendEmail } from "../dispatchers/email.dispatcher";
import { sendSms } from "../dispatchers/sms.dispatcher";
import { messageFor } from "./messages";

const logger = createLogger("notification-delivery");

/** Retries for about two hours. */
const MAX_ATTEMPTS = 8;
const FIRST_RETRY_MS = 60_000;
/** How long one instance may take. After that another one may send the message. */
const LEASE_MS = 5 * 60_000;
/** The address comes in an event of its own, which can arrive after the event to write about. */
const CONTACT_WAIT_MS = 2 * 60 * 60_000;

class NoContactError extends Error {}

async function send({ id, userId, channel, eventType, payload }: NotificationLog): Promise<void> {
    const contact = await prisma.contact.findUnique({ where: { userId } });
    if (!contact) throw new NoContactError("No contact details for this user");
    const message = messageFor(eventType, JSON.parse(payload));
    if (!message) throw new Error(`No message for ${eventType}`);

    if (channel === "SMS") {
        if (!contact.phone) throw new Error("This user has no phone number");
        await sendSms(contact.phone, message.text);
        return;
    }
    try {
        await sendEmail({ messageId: `<${id}@civicpulse>`, to: contact.email, ...message });
    } catch (err) {
        throw new Error(String(err).replaceAll(contact.email, "[recipient]")); // mail servers quote the address
    }
}

/**
 * Sends one queued email or SMS. Returns false when none is due.
 * Each is reserved by one instance, so it goes out once. The exception: an instance that dies after the mail
 * server took the message and before it is marked as sent. It is sent again with the same Message-ID.
 */
export async function deliverNext(): Promise<boolean> {
    const now = new Date();
    const [item] = await prisma.$queryRaw<NotificationLog[]>`
        UPDATE "NotificationLog" SET attempts = attempts + 1, "nextAttemptAt" = ${new Date(now.getTime() + LEASE_MS)}
        WHERE id = (
            SELECT id FROM "NotificationLog" n WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
            AND (EXISTS (SELECT 1 FROM "Contact" c WHERE c."userId" = n."userId")
                 OR "sentAt" < ${new Date(now.getTime() - CONTACT_WAIT_MS)})
            ORDER BY "nextAttemptAt" LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        RETURNING *`;
    if (!item) return false;
    await withSpan(`send ${item.channel}`, {
        kind: SpanKind.CLIENT,
        traceparent: item.traceparent,
        attributes: { "event.type": item.eventType, "event.attempt": item.attempts },
    }, (span) => deliver(item, span));
    return true;
}

async function deliver(item: NotificationLog, span: Span): Promise<void> {
    try {
        await send(item);
    } catch (err) {
        failSpan(span);
        const giveUp = item.attempts >= MAX_ATTEMPTS || err instanceof NoContactError;
        logger.error("delivery_failed", {
            notification_id: item.id, user_id: item.userId, channel: item.channel,
            attempt: item.attempts, gave_up: giveUp, err: String(err),
        });
        await prisma.notificationLog.update({
            where: { id: item.id },
            data: {
                errorMessage: String(err),
                status: giveUp ? "FAILED" : "PENDING",
                nextAttemptAt: giveUp ? null : new Date(Date.now() + FIRST_RETRY_MS * 2 ** (item.attempts - 1)),
            },
        });
        return;
    }
    await prisma.notificationLog.update({
        where: { id: item.id },
        data: { status: "SENT", sentAt: new Date(), errorMessage: null, nextAttemptAt: null },
    });
}
