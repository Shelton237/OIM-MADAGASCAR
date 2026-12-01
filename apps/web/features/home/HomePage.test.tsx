import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { HomePage } from "./HomePage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/home",
  useSearchParams: () => new URLSearchParams(""),
}));

const SECOND = { ...PROJECT, id: "p0000000-0000-4000-8000-000000000002", code: "second", name: "Second project" };

function mockHome(options: { sitesFail?: boolean } = {}) {
  server.use(
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT, SECOND] })),
    http.get("*/api/core/periods", ({ request }) => {
      const id = new URL(request.url).searchParams.get("projectId");
      return HttpResponse.json({
        items: id === PROJECT.id ? [{ id: "round-2", label: "Round 2", from: "2026-02-01", to: "2026-02-28", status: "ongoing" }] : [],
      });
    }),
    http.get("*/api/analytics/sites", ({ request }) => {
      const id = new URL(request.url).searchParams.get("projectId");
      if (options.sitesFail && id === SECOND.id) return HttpResponse.json({ error: { code: "internal", message: "x" } }, { status: 500 });
      return HttpResponse.json({ items: id === PROJECT.id ? [{ id: "s1", shortName: "A", name: { fr: "A", en: "A" } }, { id: "s2", shortName: "B", name: { fr: "B", en: "B" } }] : [{ id: "s1", shortName: "A", name: { fr: "A", en: "A" } }] });
    }),
    http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [], counts: { open: 3, acknowledged: 0, critical: 1 } })),
    http.get("*/api/core/datasets/summary", () => HttpResponse.json({ states: [{ state: "under_review", datasets: 2, submissions: 10 }] })),
    http.get("*/api/core/audit", () => HttpResponse.json({ items: [{ id: "a1", occurredAt: "2026-11-24T08:00:00Z", action: "project.create", actorEmail: "admin@example.org", entityType: "project" }] })),
  );
}

describe("Home", () => {
  it("adds up the real figures of the accessible projects and leads to each project", async () => {
    mockHome();
    renderWithProviders(<HomePage />, { user: ADMIN, withContext: true });
    expect(await screen.findByRole("heading", { level: 1, name: /bienvenue sur MDP/ })).toBeInTheDocument();
    const tile = (label: string) => screen.getByText(label).closest("li") as HTMLElement;
    await waitFor(() => expect(within(tile("Projets accessibles")).getByText("2")).toBeInTheDocument());
    await waitFor(() => expect(within(tile("Cycles de collecte en cours (rounds)")).getByText("1")).toBeInTheDocument());
    // The second project shares one point with the first: it is counted once.
    await waitFor(() => expect(within(tile("Points de suivi (FMP)")).getByText("2")).toBeInTheDocument());
    await waitFor(() => expect(within(tile("Alertes à examiner")).getByText("6")).toBeInTheDocument());
    expect(await screen.findByText("Round 2")).toBeInTheDocument();
    expect(await screen.findByText("Aucun round")).toBeInTheDocument();
    expect(await screen.findByText("2 lots en attente de décision")).toBeInTheDocument();
    expect(await screen.findByTitle("project.create")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Ouvrir le projet/ })).toHaveLength(2);
  });

  it("says that a total is partial when one project cannot be read, instead of counting it as zero", async () => {
    mockHome({ sitesFail: true });
    renderWithProviders(<HomePage />, { user: ADMIN, withContext: true });
    expect(await screen.findByText(/les totaux affichés sont partiels/)).toBeInTheDocument();
    expect(await screen.findByText("Points de suivi : information indisponible")).toBeInTheDocument();
  });

  it("does not show the activity log to a user who may not read the audit", async () => {
    mockHome();
    renderWithProviders(<HomePage />, { user: ANALYST, withContext: true });
    expect(await screen.findByRole("heading", { level: 2, name: "Mes projets" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Activité récente" })).not.toBeInTheDocument();
  });

  it("shows the batches awaiting a decision to a member who reads the data of a project, not only to an administrator", async () => {
    mockHome();
    renderWithProviders(<HomePage />, { user: { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] }, withContext: true });
    expect(await screen.findByText("2 lots en attente de décision")).toBeInTheDocument();
  });
});
