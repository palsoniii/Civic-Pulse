import { PrismaClient } from "../generated/client";
import ids from "../../../scripts/seed-data/sla-demo-ids.json";

const prisma = new PrismaClient();
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

const departments = [
    {
        name: "Roads & Infrastructure Department",
        zone: "City-Wide",
        contactEmail: "roads@civicpulse.local",
    },
    {
        name: "Water Supply & Sewage Department",
        zone: "City-Wide",
        contactEmail: "water@civicpulse.local",
    },
    {
        name: "Electricity & Street Lighting",
        zone: "City-Wide",
        contactEmail: "electricity@civicpulse.local",
    },
    {
        name: "Solid Waste & Garbage Management - North Zone",
        zone: "North Zone",
        contactEmail: "garbage.north@civicpulse.local",
    },
    {
        name: "Solid Waste & Garbage Management - South Zone",
        zone: "South Zone",
        contactEmail: "garbage.south@civicpulse.local",
    },
    {
        name: "Parks & Public Spaces",
        zone: "City-Wide",
        contactEmail: "parks@civicpulse.local",
    },
    {
        name: "Emergency Response Unit",
        zone: "City-Wide",
        contactEmail: "emergency@civicpulse.local",
    },
] as const;

const rules = [
    { category: "POTHOLE", priority: "HIGH", resolutionHours: 24 },
    { category: "POTHOLE", priority: "CRITICAL", resolutionHours: 8 },
    { category: "WATER_LEAK", priority: "CRITICAL", resolutionHours: 4 },
    { category: "WATER_LEAK", priority: "HIGH", resolutionHours: 12 },
    { category: "STREETLIGHT", priority: "MEDIUM", resolutionHours: 72 },
    { category: "GARBAGE", priority: "LOW", resolutionHours: 120 },
] as const;

// The same complaints as complaint-service's seed. Seeding writes no events, so their view rows are written here.
const assignments = [
    {
        id: "seed-assign-sla-pothole", complaintId: ids.pothole, category: "POTHOLE", priority: "HIGH",
        departmentName: "Roads & Infrastructure Department", assignedAt: hoursAgo(30),
    },
    {
        id: "seed-assign-sla-water-leak", complaintId: ids.waterLeak, category: "WATER_LEAK", priority: "CRITICAL",
        departmentName: "Water Supply & Sewage Department", assignedAt: hoursAgo(6),
    },
    {
        id: "seed-assign-sla-streetlight", complaintId: ids.streetlight, category: "STREETLIGHT", priority: "MEDIUM",
        departmentName: "Electricity & Street Lighting", assignedAt: hoursAgo(80),
    },
    {
        id: "seed-assign-sla-garbage", complaintId: ids.garbage, category: "GARBAGE", priority: "LOW",
        departmentName: "Solid Waste & Garbage Management - North Zone", assignedAt: hoursAgo(130),
    },
] as const;

// Deletes nothing, so it is safe to run again and next to real data.
async function main(): Promise<void> {
    for (const rule of rules) {
        await prisma.slaRule.upsert({
            where: { category_priority: { category: rule.category, priority: rule.priority } },
            update: {},
            create: rule,
        });
    }

    for (const department of departments) {
        await prisma.department.upsert({
            where: { name: department.name },
            update: { zone: department.zone, contactEmail: department.contactEmail },
            create: department,
        });
    }

    for (const { id, complaintId, category, priority, departmentName, assignedAt } of assignments) {
        const { id: departmentId } = await prisma.department.findUniqueOrThrow({ where: { name: departmentName } });
        const assignment = { complaintId, departmentId, assignedBy: "seed-system", assignedAt };
        await prisma.assignment.upsert({ where: { id }, update: assignment, create: { id, ...assignment } });

        const view = {
            reporterId: ids.reporter, category, priority, status: "IN_PROGRESS",
            createdAt: assignedAt, updatedAt: assignedAt,
        };
        await prisma.complaintView.upsert({ where: { id: complaintId }, update: view, create: { id: complaintId, ...view } });
    }

    console.info("[admin-service] SLA rules, departments, and demo assignments seeded");
}

main()
    .catch((error) => {
        console.error("[admin-service] Failed to seed", error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
