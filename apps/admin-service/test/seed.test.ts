import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, it } from "vitest";
import { prisma } from "../src/prisma/client";

it("keeps departments and assignments that it did not create (D-21)", async () => {
    const department = await prisma.department.create({
        data: { name: `Operations ${randomUUID()}`, zone: "z", contactEmail: "a@b.co", assignments: { create: { complaintId: randomUUID(), assignedBy: "a" } } },
    });
    const cwd = path.resolve(__dirname, "..");
    execFileSync(path.resolve(cwd, "../../node_modules/.bin/ts-node"), ["--transpile-only", "prisma/seed.ts"], { cwd });
    expect(await prisma.assignment.count({ where: { departmentId: department.id } })).toBe(1);
    expect(await prisma.slaRule.count()).toBeGreaterThan(0);
});
