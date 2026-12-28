import { PrismaClient } from "../generated/client";
import ids from "../../../scripts/seed-data/sla-demo-ids.json";

const prisma = new PrismaClient();
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

// Four demo complaints that are past their SLA. admin-service's seed holds the matching assignments.
// Only ever touches these four ids, so it is safe to run again and next to real data.
const complaints = [
    {
        id: ids.pothole, category: "POTHOLE", priority: "HIGH", createdAt: hoursAgo(30),
        description: "Large pothole on MG Road causing vehicle damage", lat: 19.076, lng: 72.877, address: "MG Road, Mumbai",
    },
    {
        id: ids.waterLeak, category: "WATER_LEAK", priority: "CRITICAL", createdAt: hoursAgo(6),
        description: "Burst water main flooding residential street near Sector 4", lat: 19.082, lng: 72.881, address: "Sector 4, Mumbai",
    },
    {
        id: ids.streetlight, category: "STREETLIGHT", priority: "MEDIUM", createdAt: hoursAgo(80),
        description: "3 consecutive streetlights non-functional on Hill Road", lat: 19.071, lng: 72.869, address: "Hill Road, Mumbai",
    },
    {
        id: ids.garbage, category: "GARBAGE", priority: "LOW", createdAt: hoursAgo(130),
        description: "Overflowing garbage bins outside community centre", lat: 19.065, lng: 72.862, address: "Community centre, Mumbai",
    },
] as const;

async function main(): Promise<void> {
    for (const { id, ...complaint } of complaints) {
        const data = { ...complaint, reporterId: ids.reporter, status: "IN_PROGRESS" as const };
        const history = {
            fromStatus: "OPEN" as const, toStatus: "IN_PROGRESS" as const, changedBy: ids.reporter,
            reason: "Seeded demo SLA violation", changedAt: complaint.createdAt,
        };
        await prisma.complaint.upsert({
            where: { id },
            create: { id, ...data, history: { create: history } },
            update: { ...data, history: { deleteMany: {}, create: history } },
        });
    }
    console.info(`[complaint-service] Seeded ${complaints.length} demo complaints`);
}

main()
    .catch((error) => {
        console.error("[complaint-service] Failed to seed demo complaints", error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
