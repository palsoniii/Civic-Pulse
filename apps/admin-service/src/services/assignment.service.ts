import axios from "axios";
import { AppError, signServiceToken, traceHeaders } from "@civicpulse/shared-middleware";
import { enqueueEvent } from "@civicpulse/shared-redis";
import type { ComplaintAssignedPayload } from "@civicpulse/shared-types";
import { prisma, type Assignment } from "../prisma/client";

/** Complaints a department can still work on. SLA violations count exactly these. */
export const ACTIVE_STATUSES = ["OPEN", "IN_PROGRESS"];

const NEWEST_FIRST = [{ assignedAt: "desc" as const }, { id: "desc" as const }];

export interface ComplaintDetails {
    id: string;
    reporterId: string;
    category: string;
    priority: string;
    status: string;
}

export interface AssignmentListItem {
    id: string;
    complaintId: string;
    departmentId: string;
    department: {
        name: string;
    };
    assignedAt: Date;
}

export async function fetchComplaintDetails(
    complaintId: string,
    adminUserId: string,
    traceId: string
): Promise<ComplaintDetails> {
    try {
        const response = await axios.get(
            `${process.env.COMPLAINT_SERVICE_URL}/api/v1/complaints/${complaintId}`,
            {
                headers: {
                    ...traceHeaders(),
                    "x-internal-service": signServiceToken("admin-service"),
                    "x-user-id": adminUserId,
                    "x-user-role": "ADMIN",
                    "x-trace-id": traceId,
                },
                timeout: 5000,
            }
        );

        return {
            id: response.data.id,
            reporterId: response.data.reporterId,
            category: response.data.category,
            priority: response.data.priority,
            status: response.data.status,
        };
    } catch (error: unknown) {
        if (axios.isAxiosError(error) && error.response?.status === 404) {
            throw new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND");
        }

        if (axios.isAxiosError(error) && !error.response) {
            throw new AppError(502, "Complaint service unavailable", "SERVICE_UNAVAILABLE");
        }

        if (axios.isAxiosError(error)) {
            throw new AppError(
                error.response?.status ?? 502,
                "Failed to validate complaint",
                "COMPLAINT_LOOKUP_FAILED"
            );
        }

        throw error;
    }
}

export async function assignComplaint(
    complaintId: string,
    departmentId: string,
    adminUserId: string,
    traceId: string
): Promise<Assignment> {
    const complaint = await fetchComplaintDetails(complaintId, adminUserId, traceId);

    if (!ACTIVE_STATUSES.includes(complaint.status)) {
        throw new AppError(409, `A complaint that is ${complaint.status} cannot be assigned`, "NOT_ASSIGNABLE");
    }

    const department = await prisma.department.findUnique({
        where: { id: departmentId },
    });

    if (!department) {
        throw new AppError(404, "Department not found", "DEPARTMENT_NOT_FOUND");
    }

    return prisma.$transaction(async (tx) => {
        // One assignment per complaint at a time, across all instances. Held until the transaction ends
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${complaintId}))`;

        const current = await tx.assignment.findFirst({ where: { complaintId }, orderBy: NEWEST_FIRST });
        if (current?.departmentId === departmentId) {
            throw new AppError(409, "Complaint is already assigned to this department", "ALREADY_ASSIGNED");
        }

        // Earlier rows stay as history: the newest one counts
        const assignment = await tx.assignment.create({
            data: { complaintId, departmentId, assignedBy: adminUserId },
        });
        const payload: ComplaintAssignedPayload = {
            complaint_id: complaintId,
            department_id: departmentId,
            assigned_by: adminUserId,
            reporter_id: complaint.reporterId,
        };
        await enqueueEvent(tx, { type: "complaint.assigned", origin: "admin-service", key: complaintId, payload });
        return assignment;
    });
}

/** The current assignment of every complaint. */
export async function listAssignments(): Promise<AssignmentListItem[]> {
    return prisma.assignment.findMany({
        distinct: ["complaintId"],
        orderBy: NEWEST_FIRST,
        include: {
            department: {
                select: {
                    name: true,
                },
            },
        },
    });
}
