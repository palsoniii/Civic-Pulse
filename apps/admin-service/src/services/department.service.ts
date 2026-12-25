import type { Department } from "../prisma/client";
import { AppError } from "@civicpulse/shared-middleware";
import { listAssignments } from "./assignment.service";
import { prisma } from "../prisma/client";

export interface CreateDepartmentInput {
    name: string;
    zone: string;
    contactEmail: string;
}

export async function createDepartment(data: CreateDepartmentInput): Promise<Department> {
    const existing = await prisma.department.findUnique({
        where: { name: data.name },
    });

    if (existing) {
        throw new AppError(409, "Department already exists", "DEPARTMENT_EXISTS");
    }

    return prisma.department.create({ data });
}

/** Departments with the number of complaints currently assigned to each. */
export async function listDepartments() {
    const [departments, assignments] = await Promise.all([
        prisma.department.findMany({ orderBy: { createdAt: "desc" } }),
        listAssignments(),
    ]);
    const counts = new Map<string, number>();
    for (const { departmentId } of assignments) counts.set(departmentId, (counts.get(departmentId) ?? 0) + 1);

    return departments.map((department) => ({ ...department, _count: { assignments: counts.get(department.id) ?? 0 } }));
}
