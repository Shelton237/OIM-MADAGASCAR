import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { DashboardProvider } from "../lib/context";
import { PROJECT_ID } from "../mocks/fixtures";
import { dashboardsHandlers } from "../mocks/handlers";
import { newWidget } from "../lib/widgets";
import type { FilterSet, WidgetConfig } from "../types";
import { WidgetRenderer } from "./WidgetRenderer";

// Page-level tests mount many queries; give them headroom when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 6000 });

vi.mock("@/features/dashboards/charts/EChart", () => ({
  EChart: ({ label }: { label: string }) => <div role="img" aria-label={label} data-testid="chart" />,
}));

function renderWidget(widget: WidgetConfig, filters: FilterSet = {}, locale: "fr" | "en" = "fr") {
  return renderWithProviders(
    <DashboardProvider projectId={PROJECT_ID} filters={filters}>
      <WidgetRenderer widget={widget} />
    </DashboardProvider>,
    { user: ANALYST, locale },
  );
}

const keyFigure = (over: Partial<WidgetConfig> = {}): WidgetConfig => ({
  ...newWidget("keyFigure"),
  title: "Entrées cumulées",
  indicatorId: "ind-entries",
  options: { favourable: "up" },
  ...over,
});

describe("WidgetRenderer", () => {
  it("shows a key figure with a signed delta, the data timestamp and the provisional share (R-DB-6)", async () => {
    server.use(...dashboardsHandlers());
    renderWidget(keyFigure());
    expect((await screen.findAllByText(/3[\s  ]959/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/\+4,2/)).toBeInTheDocument();
    expect(screen.getByText(/Données au/)).toBeInTheDocument();
    expect(screen.getByText(/12[\s  ]% de données provisoires/)).toBeInTheDocument();
    expect(screen.getByText("Provisoire")).toBeInTheDocument();
  });

  it("offers drill-down and CSV/XLSX export links built from the effective filters (R-DB-5, R-DB-4)", async () => {
    const seen: string[] = [];
    server.use(
      http.get("*/api/analytics/query", ({ request }) => {
        seen.push(new URL(request.url).search);
        return HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, value: 5 });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    // The dashboard filters on site s1; the widget overrides with s2.
    renderWidget(keyFigure({ filters: { siteIds: ["s2"] } }), { siteIds: ["s1"] });
    await screen.findByText("5");
    expect(seen[0]).toContain("siteIds=s2");
    expect(seen[0]).not.toContain("s1");
    expect(screen.getByText(/Filtres locaux : site/)).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: /Actions du widget/ }));
    const csv = screen.getByRole("link", { name: "Exporter en CSV" });
    expect(csv.getAttribute("href")).toContain("/api/analytics/export?");
    expect(csv.getAttribute("href")).toContain("format=csv");
    expect(csv.getAttribute("href")).toContain("siteIds=s2");
    expect(screen.getByRole("link", { name: "Exporter en XLSX" }).getAttribute("href")).toContain("format=xlsx");

    await u.click(screen.getByRole("button", { name: "Voir les données sous-jacentes" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("2026-03-01")).toBeInTheDocument();
    expect(within(dialog).getByText(/Aucune réponse individuelle/)).toBeInTheDocument();
  });

  it("closes the actions menu with Escape", async () => {
    server.use(...dashboardsHandlers());
    const u = userEvent.setup();
    renderWidget(keyFigure());
    await screen.findAllByText(/3[\s  ]959/);
    await u.click(screen.getByRole("button", { name: /Actions du widget/ }));
    expect(screen.getByRole("link", { name: "Exporter en CSV" })).toBeInTheDocument();
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("link", { name: "Exporter en CSV" })).not.toBeInTheDocument();
  });

  it("renders a chart with a table alternative for time series", async () => {
    server.use(...dashboardsHandlers());
    const u = userEvent.setup();
    renderWidget({ ...newWidget("timeSeries"), title: "Flux", indicatorId: "ind-entries" });
    expect(await screen.findByTestId("chart")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Afficher en tableau" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("Entrées")).toBeInTheDocument();
    expect(within(table).getByText("Sorties")).toBeInTheDocument();
  });

  it("renders a sortable data table", async () => {
    server.use(...dashboardsHandlers());
    const u = userEvent.setup();
    renderWidget({ ...newWidget("table"), title: "Par site", indicatorId: "ind-table", groupBy: "site" });
    const rows = async () => (await screen.findAllByRole("row")).map((r) => r.textContent);
    expect((await rows())[1]).toContain("Gare");
    await u.click(screen.getByRole("button", { name: /Nombre/ }));
    await u.click(screen.getByRole("button", { name: /Nombre/ }));
    expect((await rows())[1]).toContain("Aéroport");
    expect(screen.getByRole("columnheader", { name: /Nombre/ })).toHaveAttribute("aria-sort", "descending");
  });

  it("shows free text as plain text without querying the API", async () => {
    renderWidget({ ...newWidget("text"), title: "Note", options: { text: "<b>pas du html</b>" } });
    expect(await screen.findByText("<b>pas du html</b>")).toBeInTheDocument();
    expect(screen.queryByText(/Données au/)).not.toBeInTheDocument();
  });

  it("leaves the map to the slot and shows a placeholder otherwise", async () => {
    renderWidget({ ...newWidget("map"), title: "Carte" });
    expect(await screen.findByText(/module cartographique/)).toBeInTheDocument();
  });

  it("asks for an indicator when the widget is not configured", async () => {
    renderWidget({ ...newWidget("bar"), title: "Vide" });
    expect(await screen.findByText(/pas encore configuré/)).toBeInTheDocument();
  });

  it("shows the empty state when the period has no data", async () => {
    server.use(
      http.get("*/api/analytics/query", () => HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, value: null })),
      ...dashboardsHandlers(),
    );
    renderWidget(keyFigure());
    expect(await screen.findByText("Aucune donnée pour cette sélection")).toBeInTheDocument();
  });

  it("shows a per-widget error with a retry that recovers", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/analytics/query", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ error: { code: "internal", message: "boom" } }, { status: 500 })
          : HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, value: 7 });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    renderWidget(keyFigure());
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de charger ce widget.");
    await u.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.getByText("7")).toBeInTheDocument());
  });

  it("hides counts the server suppressed (R-NF-13)", async () => {
    server.use(
      http.get("*/api/analytics/query", () =>
        HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, suppressed: true, minCount: 5 }),
      ),
      ...dashboardsHandlers(),
    );
    renderWidget(keyFigure());
    expect(await screen.findByText("< 5")).toBeInTheDocument();
  });

  it("renders in English", async () => {
    server.use(...dashboardsHandlers());
    renderWidget(keyFigure({ title: "" }), {}, "en");
    expect((await screen.findAllByText("Entries")).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Data as of/)).toBeInTheDocument();
  });
});
