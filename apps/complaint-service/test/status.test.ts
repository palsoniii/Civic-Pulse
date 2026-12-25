import { expect, it } from "vitest";
import { ComplaintStatus } from "../src/prisma/client";
import { assertValidTransition } from "../src/services/status.service";

const ALLOWED = [
    "OPEN>IN_PROGRESS", "OPEN>REJECTED", "IN_PROGRESS>RESOLVED", "IN_PROGRESS>OPEN", "RESOLVED>CLOSED", "RESOLVED>IN_PROGRESS",
];

it("allows exactly these status changes out of all 25", () => {
    const all = Object.values(ComplaintStatus);
    const allowed = all.flatMap((from) => all.map((to) => [from, to] as const)).filter(([from, to]) => {
        try { assertValidTransition(from, to); return true; } catch (err) { expect(err).toMatchObject({ statusCode: 400 }); return false; }
    });
    expect(allowed.map((pair) => pair.join(">")).sort()).toEqual([...ALLOWED].sort());
});
