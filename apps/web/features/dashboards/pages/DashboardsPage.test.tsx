import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { PROJECT_ID } from "../mocks/fixtures";
import { dashboardsHandlers } from "../mocks/handlers";
import { ProjectDashboards } from "./DashboardsPage";

// Page-level tests mount many queries; give them headroom when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 6000 });

vi.mock("@/features/dashboards/charts/EChart", () => ({
  EChart: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const REVIEWER: ClientUser = {
  ...ANALYST,
  id: "33333333-3333-4333-8333-333333333333",
  memberships: [{ projectId: PROJECT_ID, role: "hq_reviewer" }],
};

describe("ProjectDashboards", () => {
  it("shows the default dashboard with its widgets, the provisional banner and no builder for a reviewer", async () => {
    server.use(...dashboardsHandlers());
    renderWithProviders(<ProjectDashboards projectId={PROJECT_ID} />, { user: REVIEWER });
    expect(await screen.findByRole("heading", { level: 1, name: "Tableau par défaut" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Entrées cumulées" })).toBeInTheDocument();
    expect(screen.getByText("Données de test.")).toBeInTheDocument();
    expect(await screen.findByTestId("data-state-banner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Modifier" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nouveau tableau de bord" })).not.toBeInTheDocument();
  });

  it("lets an analyst edit, rename, share and save the default dashboard (R-DB-1, R-DB-7)", async () => {
    let put: Record<string, unknown> | null = null;
    server.use(
      http.put("*/api/analytics/dashboards/:id", async ({ request }) => {
        put = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...(put as object), id: "d1", projectId: PROJECT_ID, isDefault: true, ownerId: "x", updatedAt: "2026-03-17T00:00:00Z" });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    renderWithProviders(<ProjectDashboards projectId={PROJECT_ID} />, { user: ANALYST });
    await u.click(await screen.findByRole("button", { name: "Modifier" }));

    const name = screen.getByLabelText("Nom");
    await u.clear(name);
    await u.type(name, "Suivi hebdomadaire");
    await u.selectOptions(screen.getByLabelText("Partage"), "private");
    // The default dashboard can be restored, and cannot be deleted.
    expect(screen.getByRole("button", { name: "Rétablir la composition par défaut" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Supprimer" })).not.toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "Enregistrer le tableau de bord" }));
    await waitFor(() => expect(put).not.toBeNull());
    expect(put).toMatchObject({ name: "Suivi hebdomadaire", visibility: "private" });
    expect((put as unknown as { widgets: unknown[] }).widgets).toHaveLength(2);
  });

  it("composes a new dashboard from the library: add, configure, reorder, save (POST)", async () => {
    type Posted = { name: string; projectId: string; widgets: { type: string; indicatorId?: string; filters: object }[] };
    const posted: Posted[] = [];
    server.use(
      http.post("*/api/analytics/dashboards", async ({ request }) => {
        const payload = (await request.json()) as Posted;
        posted.push(payload);
        return HttpResponse.json({ ...payload, id: "d9", isDefault: false, ownerId: "x", visibility: "private", filters: {}, updatedAt: "2026-03-17T00:00:00Z" }, { status: 201 });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    renderWithProviders(<ProjectDashboards projectId={PROJECT_ID} />, { user: ANALYST });
    await u.click(await screen.findByRole("button", { name: "Nouveau tableau de bord" }));
    expect(screen.getByRole("button", { name: "Enregistrer le tableau de bord" })).toBeDisabled();
    await u.type(screen.getByLabelText("Nom"), "Mon tableau");

    // Add a bar chart bound to an indicator, with a local site filter.
    await u.selectOptions(screen.getByLabelText("Ajouter un widget"), "bar");
    await u.click(screen.getByRole("button", { name: "Ajouter" }));
    const dialog = await screen.findByRole("dialog", { name: "Configurer le widget" });
    expect(within(dialog).getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    await u.selectOptions(await within(dialog).findByLabelText("Indicateur"), "ind-entries");
    await u.click(within(dialog).getByText("Filtres propres à ce widget"));
    await u.click(within(dialog).getByLabelText("Surcharger : site"));
    await u.selectOptions(await within(dialog).findByLabelText("Point de suivi"), "s2");
    await u.click(within(dialog).getByRole("button", { name: "Enregistrer" }));

    // Add a second widget and move it before the first.
    await u.selectOptions(screen.getByLabelText("Ajouter un widget"), "text");
    await u.click(screen.getByRole("button", { name: "Ajouter" }));
    const second = await screen.findByRole("dialog", { name: "Configurer le widget" });
    await u.click(within(second).getByRole("button", { name: "Enregistrer" }));
    await u.click(screen.getByRole("button", { name: /Déplacer « Texte libre » vers le début/ }));

    await u.click(screen.getByRole("button", { name: "Enregistrer le tableau de bord" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    const body = posted[0] as Posted;
    expect(body.projectId).toBe(PROJECT_ID);
    expect(body.widgets.map((w) => w.type)).toEqual(["text", "bar"]);
    expect(body.widgets[1]).toMatchObject({ indicatorId: "ind-entries", filters: { siteIds: ["s2"] } });
  });

  it("shows an empty state with a create button when the project has no dashboard", async () => {
    server.use(...dashboardsHandlers([]));
    renderWithProviders(<ProjectDashboards projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByText("Aucun tableau de bord pour ce projet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Nouveau tableau de bord" }).length).toBeGreaterThan(0);
  });

  it("shows an error with retry when the list cannot be loaded", async () => {
    server.use(
      http.get("*/api/analytics/dashboards", () => HttpResponse.json({ error: { code: "internal", message: "x" } }, { status: 500 })),
      ...dashboardsHandlers(),
    );
    renderWithProviders(<ProjectDashboards projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de charger les tableaux de bord.");
  });
});
