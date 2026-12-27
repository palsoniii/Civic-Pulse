import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { StatusTimeline } from "../src/components/complaints/StatusTimeline";
import type { ComplaintHistory } from "../src/types";

const entry = (fromStatus: string, toStatus: string) =>
    ({ id: toStatus, complaintId: "c", fromStatus, toStatus, changedBy: "u", createdAt: "2026-12-25T10:00:00Z" }) as ComplaintHistory;
const labels = (...history: ComplaintHistory[]) =>
    [...renderToStaticMarkup(createElement(StatusTimeline, { history })).matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);

it("shows a new complaint as filed, and changes as from and to", () => {
    expect(labels(entry("OPEN", "OPEN"))).toEqual(["Filed"]);
    expect(labels(entry("OPEN", "IN_PROGRESS"))).toEqual(["Open", "In Progress"]);
});
