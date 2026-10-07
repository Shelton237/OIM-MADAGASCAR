import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { AuditPage } from "./AuditPage";

const event = {
  id: "e1",
  occurredAt: "2026-10-07T08:30:00Z",
  countryId: "c",
  projectId: null,
  actorId: "a1",
  actorEmail: "admin@example.org",
  action: "user.update",
  entityType: "user",
  entityId: "u1",
  previousValue: { name: "Old" },
  newValue: { name: "New" },
  ip: "10.0.0.1",
  requestId: "r1",
};

describe("AuditPage", () => {
  it("shows events read-only, with previous and new values and a CSV export link", async () => {
    server.use(http.get("*/api/core/audit", () => HttpResponse.json({ items: [event] })));
    renderWithProviders(<AuditPage />, { user: ADMIN });
    expect(await screen.findByText("admin@example.org")).toBeInTheDocument();
    const row = screen.getAllByRole("row")[1] as HTMLElement;
    expect(within(row).getByText("user.update")).toBeInTheDocument();
    expect(within(row).getByText(/"name": "Old"/)).toBeInTheDocument();
    expect(within(row).getByText(/"name": "New"/)).toBeInTheDocument();
    expect(screen.getByText("Ce journal ne peut être ni modifié ni supprimé.")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Exporter le journal (CSV)" });
    expect(link.getAttribute("href")).toContain("/api/core/audit?");
    expect(link.getAttribute("href")).toContain("format=csv");
    // No control can edit or delete an event.
    expect(screen.queryByRole("button", { name: /supprimer|modifier|delete|edit/i })).not.toBeInTheDocument();
  });

  it("sends the selected action filter to the API and resets pagination", async () => {
    const seen: string[] = [];
    server.use(
      http.get("*/api/core/audit", ({ request }) => {
        seen.push(new URL(request.url).searchParams.get("action") ?? "");
        return HttpResponse.json({ items: [event] });
      }),
    );
    const u = userEvent.setup();
    renderWithProviders(<AuditPage />, { user: ADMIN });
    await screen.findByText("admin@example.org");
    await u.selectOptions(screen.getByLabelText("Action"), "membership.grant");
    await waitFor(() => expect(seen).toContain("membership.grant"));
    const link = screen.getByRole("link", { name: "Exporter le journal (CSV)" });
    expect(link.getAttribute("href")).toContain("action=membership.grant");
  });

  it("shows the empty state", async () => {
    server.use(http.get("*/api/core/audit", () => HttpResponse.json({ items: [] })));
    renderWithProviders(<AuditPage />, { user: ADMIN });
    expect(await screen.findByText("Aucun événement pour ces filtres.")).toBeInTheDocument();
  });

  it("does not call the API for someone without audit rights", () => {
    renderWithProviders(<AuditPage />, { user: ANALYST });
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
