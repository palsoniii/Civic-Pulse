import "../config/env";
import axios from "axios";
import { signServiceToken } from "@civicpulse/shared-middleware";
import { prisma } from "../prisma/client";

/**
 * One-off backfill of the ComplaintView read model from complaint-service.
 * Needed for complaints that existed before the projection consumer started
 * (or were inserted without going through the outbox, e.g. seed data).
 * Safe to re-run: rows are only overwritten by newer data.
 */

interface ComplaintRecord {
    id: string;
    reporterId: string;
    category: string;
    priority: string;
    status: string;
    createdAt: string;
    updatedAt: string;
}

const PAGE_SIZE = 100;

async function fetchAfter(cursor?: string): Promise<ComplaintRecord[]> {
    const response = await axios.get(`${process.env.COMPLAINT_SERVICE_URL}/api/v1/complaints`, {
        headers: {
            "x-internal-service": signServiceToken("admin-service"),
            "x-user-id": "admin-service-backfill",
            "x-user-role": "ADMIN",
            "x-trace-id": `complaint-view-backfill-${Date.now()}`,
        },
        params: { limit: PAGE_SIZE, cursor },
        timeout: 10000,
    });

    return response.data.data;
}

async function upsertComplaint(complaint: ComplaintRecord): Promise<"created" | "updated" | "skipped"> {
    const { id, reporterId, category, priority, status } = complaint;
    const updatedAt = new Date(complaint.updatedAt);

    // Live events change these rows meanwhile, so the database decides which data is newer
    const created = await prisma.complaintView.createMany({
        data: [{ id, reporterId, category, priority, status, createdAt: new Date(complaint.createdAt), updatedAt }],
        skipDuplicates: true,
    });
    if (created.count) return "created";

    const updated = await prisma.complaintView.updateMany({
        where: { id, updatedAt: { lt: updatedAt } },
        data: { status, priority, updatedAt },
    });
    return updated.count ? "updated" : "skipped";
}

async function main(): Promise<void> {
    const totals = { created: 0, updated: 0, skipped: 0 };
    let cursor: string | undefined;

    for (;;) {
        const complaints = await fetchAfter(cursor);
        if (complaints.length === 0) break;

        for (const complaint of complaints) {
            totals[await upsertComplaint(complaint)] += 1;
        }
        cursor = complaints[complaints.length - 1].id;
    }

    console.info(`[admin-service] ComplaintView backfill done: ${JSON.stringify(totals)}`);
}

main()
    .catch((error) => {
        console.error("[admin-service] ComplaintView backfill failed:", error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
