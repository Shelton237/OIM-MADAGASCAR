import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, type RequestHandler } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { MapRenderer } from "../lib/context";
import { PROJECT_ID } from "../mocks/fixtures";
import { demoHandlers } from "../mocks/handlers";
import { ProjectDashboards } from "./DashboardsPage";

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

vi.mock("@/features/dashboards/charts/EChart", () => ({
  EChart: ({ label }: { label: string }) => <div role="img" aria-label={label} data-testid="chart" />,
}));

function setup(renderMap?: MapRenderer, locale: "fr" | "en" = "fr", extra: RequestHandler[] = []) {
  server.use(...extra, ...demoHandlers());
  return renderWithProviders(
    <ProjectDashboards projectId={PROJECT_ID} projectName="Surveillance Mpox" roundLabel="Round 1" renderMap={renderMap} />,
    { user: ANALYST, locale },
  );
}

describe("reference layout of the default dashboard", () => {
  it("draws six key figures with their sub-titles and the delta over seven days", async () => {
    const queries: URLSearchParams[] = [];
    setup(undefined, "fr", [
      http.get("*/api/analytics/query", ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        return undefined;
      }),
    ]);
    const strip = await screen.findByRole("region", { name: "Chiffres clés" });
    await within(strip).findByText(/34[\s\u202f\u00a0]546/);
    expect(await within(strip).findByText("cumul au 02/06")).toBeInTheDocument();
    expect(await within(strip).findByText(/1[\s\u202f\u00a0]157 femmes · 43 %/)).toBeInTheDocument();
    expect(await within(strip).findByText("31 % des mouvements")).toBeInTheDocument();
    expect(await within(strip).findByText("Mahajanga · Boeny")).toBeInTheDocument();
    expect(await within(strip).findByText("1 critique")).toBeInTheDocument();
    expect(await within(strip).findByText(/sur 7 j/)).toBeInTheDocument();
    expect(within(strip).getByLabelText(/En baisse de 2/)).toBeInTheDocument();
    for (const label of ["Voyageurs observés", "Entretiens réalisés", "Entrées", "Sorties", "Points de suivi actifs", "Alertes ouvertes"])
      expect(within(strip).getByText(label)).toBeInTheDocument();
    // options.compareDays is sent to /query as compareDays, for the widget that asks for it only.
    const compared = queries.filter((q) => q.get("compareDays"));
    expect(compared.length).toBeGreaterThan(0);
    expect(compared.every((q) => q.get("compareDays") === "7" && q.get("indicatorId") === "ind-entries")).toBe(true);
  });

  it("groups the movements of the day, their trend and the origins into one national panel with a provisional badge", async () => {
    setup();
    const panel = await screen.findByRole("region", { name: /Madagascar - vue nationale/ });
    // No typed title: indicator label of the interface language, dated with the day of the widget.
    expect(await within(panel).findByText("Voyageurs observés le 02/06")).toBeInTheDocument();
    expect(await within(panel).findByText("410")).toBeInTheDocument();
    expect(await within(panel).findByRole("img", { name: /Évolution quotidienne/ })).toBeInTheDocument();
    expect(await within(panel).findByText("Principales régions d'origine")).toBeInTheDocument();
    expect(await within(panel).findByText("55 %")).toBeInTheDocument();
    expect(within(panel).getByText("Provisoire")).toBeInTheDocument();
    expect(within(panel).getByText(/Données au/)).toBeInTheDocument();
    // The two source widgets are not drawn a second time as frames.
    expect(screen.queryByRole("heading", { name: "Entrées le 02/06" })).not.toBeInTheDocument();
  });

  it("groups the four quality indicators under the plan title", async () => {
    setup();
    const block = await screen.findByRole("region", { name: "Qualité des données" });
    expect(within(block).getByText("Plan AQD SIS 2024-2027")).toBeInTheDocument();
    expect(await within(block).findByText(/97,8/)).toBeInTheDocument();
    expect(await within(block).findByText(/91,2/)).toBeInTheDocument();
    expect(await within(block).findByText("14")).toBeInTheDocument();
    expect(await within(block).findByText("11")).toBeInTheDocument();
    for (const label of ["Complétude", "Promptitude < 24 h", "Doublons détectés", "Lieux non résolus"]) expect(within(block).getByText(label)).toBeInTheDocument();
  });

  it("shows the traveller profile: ring with legend, female/male split per age band, transport bars", async () => {
    setup();
    const block = await screen.findByRole("region", { name: "Profil des voyageurs" });
    expect(await within(block).findByText(/2[\s\u202f\u00a0]709 entretiens/)).toBeInTheDocument();
    expect(await within(block).findByText("69 %")).toBeInTheDocument();
    expect(within(block).getByText("31 %")).toBeInTheDocument();
    expect(await within(block).findByRole("img", { name: /15 - 30 ans : femmes 46 %, hommes 54 %/ })).toBeInTheDocument();
    expect(within(block).getByRole("img", { name: /30 ans et plus : femmes 42 %, hommes 58 %/ })).toBeInTheDocument();
    expect(within(block).getByText("Bus / taxi-brousse")).toBeInTheDocument();
    expect(within(block).getByText("45 %")).toBeInTheDocument();
  });

  it("draws the flows as one chart with a table alternative, and keeps drill-down on the block", async () => {
    const u = userEvent.setup();
    setup();
    const flows = await screen.findByRole("region", { name: "Flux enregistrés aux points d'entrée" });
    expect(await within(flows).findByTestId("chart")).toBeInTheDocument();
    await u.click(within(flows).getByRole("button", { name: "Afficher en tableau" }));
    const table = await within(flows).findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Entrées" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Sorties" })).toBeInTheDocument();
    await u.click(within(flows).getByRole("button", { name: /Actions du widget/ }));
    expect(screen.getByRole("button", { name: "Voir les données sous-jacentes" })).toBeInTheDocument();
  });

  it("drives the map with the tabs, the hub of the project and the entries and exits of the last day", async () => {
    const u = userEvent.setup();
    const seen: { mode: string; hubName?: string; summary: unknown; aside: boolean }[] = [];
    const renderMap: MapRenderer = ({ mode, hubName, summary, aside }) => {
      seen.push({ mode, hubName, summary, aside: Boolean(aside) });
      return <div data-testid="map">{mode}</div>;
    };
    setup(renderMap);
    const tabs = await screen.findByRole("group", { name: "Lecture de la carte" });
    expect(within(tabs).getByRole("button", { name: "Origine des flux" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(seen.at(-1)).toMatchObject({ mode: "origin", hubName: "Mahajanga", summary: { entries: 269, exits: 141 }, aside: true }));
    await u.click(within(tabs).getByRole("button", { name: "Destinations" }));
    await waitFor(() => expect(screen.getByTestId("map")).toHaveTextContent("destination"));
    expect(within(tabs).getByRole("button", { name: "Destinations" })).toHaveAttribute("aria-pressed", "true");
    await u.click(within(tabs).getByRole("button", { name: "Points seuls" }));
    await waitFor(() => expect(screen.getByTestId("map")).toHaveTextContent("points"));
    expect(new URLSearchParams(window.location.search).get("mode")).toBe("points");
  });

  it("writes the sub-title from the project, the round, the zone and the last day", async () => {
    setup();
    expect(await screen.findByText(/Surveillance Mpox · Round 1 · Mahajanga, région Boeny · mardi 2 juin 2026/)).toBeInTheDocument();
  });

  it("is translated in English", async () => {
    setup(undefined, "en");
    expect(await screen.findByRole("region", { name: "Data quality" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Madagascar - national view" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Map reading" })).toBeInTheDocument();
    expect(await screen.findByText("total to 06/02")).toBeInTheDocument();
  });

  it("keeps the flat grid with its controls while the default dashboard is edited", async () => {
    const u = userEvent.setup();
    setup();
    await u.click(await screen.findByRole("button", { name: "Modifier" }));
    expect(screen.queryByRole("region", { name: "Chiffres clés" })).not.toBeInTheDocument();
    expect((await screen.findAllByRole("button", { name: /Réduire la largeur de/ })).length).toBe(18);
  });
});
