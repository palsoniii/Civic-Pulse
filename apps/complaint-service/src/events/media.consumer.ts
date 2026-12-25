import type { AppEvent, MediaUploadedPayload } from "@civicpulse/shared-types";
import type { Prisma } from "../prisma/client";

/** Links an uploaded photo to its complaint. Runs at most once per event. */
export async function linkMedia(event: AppEvent, tx: Prisma.TransactionClient): Promise<void> {
    if (event.event_type !== "media.uploaded") return;

    const payload = event.payload as unknown as MediaUploadedPayload;
    await tx.mediaRef.create({
        data: {
            complaintId: payload.complaint_id,
            mediaUrl: payload.url,
            thumbnailUrl: payload.thumbnail_url,
            mediaType: "image",
        },
    });
}
