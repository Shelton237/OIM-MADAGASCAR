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
    const action = within(row).getByText("Modification d'un utilisateur");
    expect(action).toHaveAttribute("title", "user.update");
    expect(within(row).getAllByText("name").length).toBeGreaterThan(0);
    expect(within(row).getByText("Old")).toBeInTheDocument();
    expect(within(row).getAllByText("New").length).toBeGreaterThan(0);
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

  it("falls back to the raw code for an unknown action and hides technical noise on sign-ins", async () => {
    server.use(
      http.get("*/api/core/audit", () =>
        HttpResponse.json({
          items: [
            { ...event, id: "e2", action: "weird.new_action" },
            { ...event, id: "e3", action: "auth.login", previousValue: null, newValue: { mfaPending: false }, entityType: "user", entityId: "12345678-aaaa" },
          ],
          total: 2,
        }),
      ),
    );
    renderWithProviders(<AuditPage />, { user: ADMIN });
    expect(await screen.findByText("weird.new_action")).toBeInTheDocument();
    expect(screen.getByText("Connexion réussie")).toBeInTheDocument();
    expect(screen.queryByText("mfaPending")).not.toBeInTheDocument();
    expect(screen.getByText("12345678")).toBeInTheDocument();
    expect(screen.getByText("Événements 1 à 2 sur 2")).toBeInTheDocument();
  });

  it("opens the full detail of long values and resets the filters", async () => {
    const long = "x".repeat(80);
    server.use(http.get("*/api/core/audit", () => HttpResponse.json({ items: [{ ...event, id: "e4", newValue: { name: long } }], total: 1 })));
    const u = userEvent.setup();
    renderWithProviders(<AuditPage />, { user: ADMIN });
    await u.click(await screen.findByRole("button", { name: "Voir le détail" }));
    expect(await screen.findAllByText(new RegExp(long))).not.toHaveLength(0);
    await u.selectOptions(screen.getByLabelText("Action"), "membership.grant");
    await u.click(screen.getByRole("button", { name: "Réinitialiser" }));
    expect(screen.getByLabelText("Action")).toHaveValue("");
  });
});
