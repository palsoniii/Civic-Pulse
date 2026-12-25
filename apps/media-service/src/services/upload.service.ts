import { AppError, signServiceToken, traceHeaders } from "@civicpulse/shared-middleware";
import { enqueueEvent } from "@civicpulse/shared-redis";
import type { AppEvent, MediaConfirmedPayload, MediaUploadedPayload } from "@civicpulse/shared-types";
import { env } from "../config/env";
import { prisma, type Prisma, type Upload } from "../prisma/client";
import { BadImageError, makePhoto } from "./image";
import { originalKey, photoKey, readOriginal, remove, savePhoto, thumbnailKey, uploadForm } from "./storage";

const SERVICE = "media-service";
export const MAX_PHOTOS = 5;
/** Longer than an upload link works, so nothing arrives after the clean-up. */
const KEEP_MS = 30 * 60_000;

/** Asked at the source: the form uploads right after creating the complaint, before an event could have arrived. */
async function assertOwner(complaintId: string, userId: string): Promise<void> {
    const res = await fetch(`${env.COMPLAINT_SERVICE_URL}/api/v1/complaints/${complaintId}/owner`, {
        headers: { ...traceHeaders(), "x-internal-service": signServiceToken(SERVICE) },
        signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (res?.status === 404) throw new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND");
    if (!res?.ok) throw new AppError(503, "Complaint service unavailable", "SERVICE_UNAVAILABLE");
    const { reporterId } = (await res.json()) as { reporterId: string };
    if (reporterId !== userId) throw new AppError(403, "Only the person who filed the complaint can add photos", "NOT_OWNER");
}

export async function startUpload(complaintId: string, contentType: string, userId: string) {
    await assertOwner(complaintId, userId);
    const upload = await prisma.$transaction(async (tx) => {
        // One at a time per complaint, across all instances, so the count below holds
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${complaintId}))`;
        const used = await tx.upload.count({ where: { complaintId, status: { not: "FAILED" } } });
        if (used >= MAX_PHOTOS) throw new AppError(409, `A complaint can have ${MAX_PHOTOS} photos`, "TOO_MANY_PHOTOS");
        return tx.upload.create({ data: { complaintId, ownerId: userId } });
    });
    return { id: upload.id, ...(await uploadForm(upload.id, contentType)) };
}

/** Hands the file to a worker. Asking again changes nothing and returns the current state. */
export async function confirmUpload(id: string, ownerId: string): Promise<Pick<Upload, "id" | "status" | "error">> {
    return prisma.$transaction(async (tx) => {
        const { count } = await tx.upload.updateMany({
            where: { id, ownerId, status: "PENDING", createdAt: { gt: new Date(Date.now() - KEEP_MS) } },
            data: { status: "PROCESSING" },
        });
        const upload = await tx.upload.findFirst({
            where: { id, ownerId },
            select: { id: true, status: true, error: true, complaintId: true },
        });
        if (!upload) throw new AppError(404, "Upload not found", "UPLOAD_NOT_FOUND");
        if (upload.status === "PENDING") throw new AppError(410, "This upload has expired. Add the photo again.", "UPLOAD_EXPIRED");
        const { complaintId, ...result } = upload;
        if (count === 1) {
            const payload: MediaConfirmedPayload = { media_id: id, complaint_id: complaintId };
            await enqueueEvent(tx, { type: "media.confirmed", origin: SERVICE, key: complaintId, payload });
        }
        return result;
    });
}

/** What the owner sees while photos are not on the complaint yet, or never will be. */
export function listUploads(complaintId: string, ownerId: string) {
    return prisma.upload.findMany({
        where: { complaintId, ownerId, status: { not: "PENDING" } },
        select: { id: true, status: true, error: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
}

/** Turns an uploaded file into a photo. A file that is no photo fails at once, anything else is retried. */
export async function processUpload(event: AppEvent, tx: Prisma.TransactionClient): Promise<void> {
    if (event.event_type !== "media.confirmed") return;
    const { media_id: id, complaint_id: complaintId } = event.payload as unknown as MediaConfirmedPayload;
    // Given up on earlier, and now replayed from the dead-letter stream
    if (!(await tx.upload.findFirst({ where: { id, status: "PROCESSING" } }))) return;

    try {
        const original = await readOriginal(id);
        if (!original) throw new BadImageError("The photo was not uploaded");
        const { photo, thumbnail } = await makePhoto(original);
        await Promise.all([savePhoto(photoKey(id), photo), savePhoto(thumbnailKey(id), thumbnail)]);
    } catch (err) {
        if (!(err instanceof BadImageError)) throw err;
        await tx.upload.updateMany({ where: { id, status: "PROCESSING" }, data: { status: "FAILED", error: err.message } });
        return;
    }

    const { count } = await tx.upload.updateMany({ where: { id, status: "PROCESSING" }, data: { status: "READY" } });
    if (count === 0) return;
    const payload: MediaUploadedPayload = {
        media_id: id, complaint_id: complaintId, url: photoKey(id), thumbnail_url: thumbnailKey(id),
    };
    await enqueueEvent(tx, { type: "media.uploaded", origin: SERVICE, key: complaintId, payload });
}

/** After the last retry */
export async function markFailed(event: AppEvent): Promise<void> {
    if (event.event_type !== "media.confirmed") return;
    await prisma.upload.updateMany({
        where: { id: (event.payload as unknown as MediaConfirmedPayload).media_id, status: "PROCESSING" },
        data: { status: "FAILED", error: "The photo could not be processed" },
    });
}

/** Removes original files that are done with, and uploads nobody confirmed. */
export async function cleanUp(): Promise<boolean> {
    const BATCH = 50;
    const uploads = await prisma.upload.findMany({
        where: { originalDeleted: false, status: { not: "PROCESSING" }, createdAt: { lt: new Date(Date.now() - KEEP_MS) } },
        orderBy: { createdAt: "asc" },
        take: BATCH,
    });
    for (const { id, status } of uploads) {
        await remove(originalKey(id), ...(status === "READY" ? [] : [photoKey(id), thumbnailKey(id)]));
        if (status === "PENDING") await prisma.upload.deleteMany({ where: { id } });
        else await prisma.upload.updateMany({ where: { id }, data: { originalDeleted: true } });
    }
    return uploads.length === BATCH;
}
