import { AppError } from "@civicpulse/shared-middleware";
import { enqueueEvent } from "@civicpulse/shared-redis";
import { prisma } from "../prisma/client";
import { assertValidTransition } from "./status.service";
import { ComplaintStatus, Category, Priority } from "../prisma/client";
import type {
    ComplaintCreatedPayload,
    ListComplaintsQuery,
    StatusChangedPayload,
} from "@civicpulse/shared-types";

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

export interface CreateComplaintInput {
    category: Category;
    description: string;
    lat: number;
    lng: number;
    address?: string;
    priority?: Priority;
}

const SERVICE = "complaint-service";

export interface ChangeStatusInput {
    status: ComplaintStatus;
    reason?: string;
}

// ─────────────────────────────────────────────
// createComplaint
// ─────────────────────────────────────────────

export async function createComplaint(data: CreateComplaintInput, reporterId: string) {
    return prisma.$transaction(async (tx) => {
        const complaint = await tx.complaint.create({
            data: {
                reporterId,
                category: data.category,
                description: data.description,
                lat: data.lat,
                lng: data.lng,
                address: data.address,
                priority: data.priority ?? Priority.MEDIUM,
            },
        });

        const eventPayload: ComplaintCreatedPayload = {
            complaint_id: complaint.id,
            reporter_id: complaint.reporterId,
            category: complaint.category,
            description: complaint.description,
            lat: complaint.lat,
            lng: complaint.lng,
            priority: complaint.priority,
            status: complaint.status,
        };

        await enqueueEvent(tx, {
            type: "complaint.created",
            origin: SERVICE,
            key: complaint.id,
            payload: eventPayload,
            timestamp: complaint.updatedAt,
        });

        return complaint;
    });
}

// ─────────────────────────────────────────────
// listComplaints
// ─────────────────────────────────────────────

export async function listComplaints({ category, status, page, limit, cursor }: ListComplaintsQuery) {
    const where = {
        ...(status ? { status } : {}),
        ...(category ? { category } : {}),
    };

    // Not Prisma's cursor: that loses a row when the cursor row has stopped matching the filter
    const last = cursor ? await prisma.complaint.findUnique({ where: { id: cursor }, select: { createdAt: true } }) : null;
    if (cursor && !last) throw new AppError(400, "Unknown cursor", "INVALID_CURSOR");
    const after = last && {
        OR: [{ createdAt: { lt: last.createdAt } }, { createdAt: last.createdAt, id: { lt: cursor } }],
    };

    const [data, total] = await Promise.all([
        prisma.complaint.findMany({
            where: { ...where, ...after },
            skip: after ? 0 : (page - 1) * limit,
            take: limit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
        prisma.complaint.count({ where }),
    ]);

    return { data, total, page, limit };
}

// ─────────────────────────────────────────────
// getMyComplaints
// ─────────────────────────────────────────────

export async function getMyComplaints(reporterId: string, page: number, limit: number) {
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
        prisma.complaint.findMany({
            where: { reporterId },
            skip,
            take: limit,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
        prisma.complaint.count({ where: { reporterId } }),
    ]);

    return { data, total, page, limit };
}

// ─────────────────────────────────────────────
// getComplaintById
// ─────────────────────────────────────────────

export async function getComplaintById(id: string) {
    return prisma.complaint.findUnique({
        where: { id },
        include: {
            history: { orderBy: { changedAt: "asc" } },
            mediaRefs: true,
        },
    });
}

export async function getReporterId(id: string): Promise<string | undefined> {
    return (await prisma.complaint.findUnique({ where: { id }, select: { reporterId: true } }))?.reporterId;
}

// ─────────────────────────────────────────────
// changeStatus
// ─────────────────────────────────────────────

export async function changeStatus(
    id: string,
    input: ChangeStatusInput,
    changedBy: string
) {
    return prisma.$transaction(async (tx) => {
        // 1. Load current complaint
        const complaint = await tx.complaint.findUnique({ where: { id } });
        if (!complaint) return null;

        // 2. Guard: validate transition
        assertValidTransition(complaint.status, input.status);

        // 3. Update, only if nobody else changed the status since step 1.
        // The time always moves forward, even between instances whose clocks differ: readers order changes by it.
        const updatedAt = new Date(Math.max(Date.now(), complaint.updatedAt.getTime() + 1));
        const { count } = await tx.complaint.updateMany({
            where: { id, status: complaint.status },
            data: { status: input.status, updatedAt },
        });
        if (count === 0) {
            throw new AppError(409, "The status was changed by someone else. Reload and try again.", "STATUS_CONFLICT");
        }

        // 4. Append StatusHistory row (in same transaction)
        await tx.statusHistory.create({
            data: {
                complaintId: id,
                fromStatus: complaint.status,
                toStatus: input.status,
                changedBy,
                reason: input.reason,
            },
        });

        // 5. Write Outbox event
        const eventPayload: StatusChangedPayload = {
            complaint_id: id,
            reporter_id: complaint.reporterId,
            from_status: complaint.status,
            to_status: input.status,
            changed_by: changedBy,
            reason: input.reason,
        };
        await enqueueEvent(tx, {
            type: "complaint.status_changed",
            origin: SERVICE,
            key: id,
            payload: eventPayload,
            timestamp: updatedAt,
        });

        // 6. Read last, so the answer includes this change
        return tx.complaint.findUnique({
            where: { id },
            include: {
                history: { orderBy: { changedAt: "asc" } },
                mediaRefs: true,
            },
        });
    });
}
