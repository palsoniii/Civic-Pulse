import { prisma } from "../prisma/client";
import { ACTIVE_STATUSES } from "./assignment.service";

export interface SlaViolation {
    complaintId: string;
    departmentId: string;
    assignedAt: Date;
    resolutionHours: number;
    hoursOverdue: number;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * Assigned complaints that are still being worked on and past their limit.
 * The clock runs from the first assignment, so passing a complaint on does not reset it.
 */
export async function getSlaViolations(now = Date.now()): Promise<SlaViolation[]> {
    const [rules, assignments, complaints] = await Promise.all([
        prisma.slaRule.findMany(),
        prisma.assignment.findMany({ orderBy: [{ assignedAt: "asc" }, { id: "asc" }] }),
        prisma.complaintView.findMany({ where: { status: { in: ACTIVE_STATUSES } } }),
    ]);
    const complaintsById = new Map(complaints.map((complaint) => [complaint.id, complaint]));
    const hoursByRule = new Map(rules.map((rule) => [`${rule.category}/${rule.priority}`, rule.resolutionHours]));

    const byComplaint = new Map<string, { firstAssignedAt: Date; departmentId: string }>();
    for (const { complaintId, departmentId, assignedAt } of assignments) {
        const firstAssignedAt = byComplaint.get(complaintId)?.firstAssignedAt ?? assignedAt;
        byComplaint.set(complaintId, { firstAssignedAt, departmentId });
    }

    const violations: SlaViolation[] = [];
    for (const [complaintId, { firstAssignedAt, departmentId }] of byComplaint) {
        const complaint = complaintsById.get(complaintId);
        const resolutionHours = complaint && hoursByRule.get(`${complaint.category}/${complaint.priority}`);
        if (resolutionHours === undefined) continue;

        const hoursOverdue = (now - firstAssignedAt.getTime()) / HOUR_MS - resolutionHours;
        if (hoursOverdue <= 0) continue;
        violations.push({
            complaintId,
            departmentId,
            assignedAt: firstAssignedAt,
            resolutionHours,
            hoursOverdue: Number(hoursOverdue.toFixed(2)),
        });
    }
    return violations;
}
