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

async function fetchPage(page: number): Promise<{ data: ComplaintRecord[]; total: number }> {
    const response = await axios.get(`${process.env.COMPLAINT_SERVICE_URL}/api/v1/complaints`, {
        headers: {
            "x-internal-service": signServiceToken("admin-service"),
            "x-user-id": "admin-service-backfill",
            "x-user-role": "ADMIN",
            "x-trace-id": `complaint-view-backfill-${Date.now()}`,
        },
        params: { page, limit: PAGE_SIZE },
        timeout: 10000,
    });

    return response.data;
}

async function upsertComplaint(complaint: ComplaintRecord): Promise<"created" | "updated" | "skipped"> {
    const updatedAt = new Date(complaint.updatedAt);
    const existing = await prisma.complaintView.findUnique({ where: { id: complaint.id } });

    if (!existing) {
        await prisma.complaintView.create({
            data: {
                id: complaint.id,
                reporterId: complaint.reporterId,
                category: complaint.category,
                priority: complaint.priority,
                status: complaint.status,
                createdAt: new Date(complaint.createdAt),
                updatedAt,
            },
        });
        return "created";
    }

    if (existing.updatedAt >= updatedAt) {
        return "skipped";
    }

    await prisma.complaintView.update({
        where: { id: complaint.id },
        data: { status: complaint.status, priority: complaint.priority, updatedAt },
    });
    return "updated";
}

async function main(): Promise<void> {
    const totals = { created: 0, updated: 0, skipped: 0 };
    let page = 1;
    let seen = 0;

    for (;;) {
        const { data, total } = await fetchPage(page);

        for (const complaint of data) {
            totals[await upsertComplaint(complaint)] += 1;
        }

        seen += data.length;
        if (data.length === 0 || seen >= total) break;
        page += 1;
    }

    console.info(`[admin-service] ComplaintView backfill done: ${JSON.stringify(totals)}`);
}

main()
    .catch((error) => {
        console.error("[admin-service] ComplaintView backfill failed:", error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
