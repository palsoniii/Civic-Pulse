import { prisma } from "../prisma/client";

export interface SlaViolation {
    complaintId: string;
    departmentId: string;
    assignedAt: Date;
    resolutionHours: number;
    hoursOverdue: number;
}

export async function getSlaViolations(): Promise<SlaViolation[]> {
    const [rules, assignments] = await Promise.all([
        prisma.slaRule.findMany(),
        prisma.assignment.findMany({
            orderBy: { assignedAt: "desc" },
        }),
    ]);

    // One local query instead of one complaint-service call per assignment
    const complaints = await prisma.complaintView.findMany({
        where: { id: { in: [...new Set(assignments.map((assignment) => assignment.complaintId))] } },
    });
    const complaintsById = new Map(complaints.map((complaint) => [complaint.id, complaint]));
    const violations: SlaViolation[] = [];

    for (const assignment of assignments) {
        const complaint = complaintsById.get(assignment.complaintId);

        if (!complaint || complaint.status !== "IN_PROGRESS") {
            continue;
        }

        const rule = rules.find(
            (candidate) =>
                candidate.category === complaint.category && candidate.priority === complaint.priority
        );

        if (!rule) {
            continue;
        }

        const elapsedMs = Date.now() - assignment.assignedAt.getTime();
        const limitMs = rule.resolutionHours * 60 * 60 * 1000;

        if (elapsedMs <= limitMs) {
            continue;
        }

        violations.push({
            complaintId: assignment.complaintId,
            departmentId: assignment.departmentId,
            assignedAt: assignment.assignedAt,
            resolutionHours: rule.resolutionHours,
            hoursOverdue: Number(((elapsedMs - limitMs) / (60 * 60 * 1000)).toFixed(2)),
        });
    }

    return violations;
}
