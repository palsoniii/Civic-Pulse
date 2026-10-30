import { prisma } from "../prisma/client";

export interface DashboardSummary {
    open: number;
    in_progress: number;
    resolved: number;
    departments: number;
}

/**
 * Counts come from the local ComplaintView read model (fed by complaints:events),
 * so the dashboard works without calling complaint-service.
 */
export async function getSummary(): Promise<DashboardSummary> {
    const [byStatus, departments] = await Promise.all([
        prisma.complaintView.groupBy({
            by: ["status"],
            _count: { _all: true },
        }),
        prisma.department.count(),
    ]);

    const countFor = (status: string): number =>
        byStatus.find((row) => row.status === status)?._count._all ?? 0;

    return {
        open: countFor("OPEN"),
        in_progress: countFor("IN_PROGRESS"),
        resolved: countFor("RESOLVED"),
        departments,
    };
}
