import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { Sidebar } from "../src/components/layout/Sidebar";

vi.mock("@/stores/auth.store", () => ({
    useAuthStore: (select: (state: object) => unknown) => select({ user: { email: "a@b.co", role: "ADMIN" } }),
}));

const highlighted = (path: string) => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Sidebar)));
    return [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>.*?<\/a>/g)].map(([link]) => link.replace(/<[^>]+>/g, ""));
};

it.each([
    ["/dashboard", "Dashboard"],
    ["/complaints", "Complaints"],
    ["/complaints/new", "New Complaint"],
    ["/complaints/42", "Complaints"],
    ["/admin", "Admin Dashboard"],
    ["/admin/sla", "Admin Dashboard"],
    ["/admin/complaints", "Manage Complaints"],
    ["/admin/complaints/42/assign", "Manage Complaints"],
])("highlights one item on %s: %s", (path, label) => {
    expect(highlighted(path)).toEqual([label]);
});
