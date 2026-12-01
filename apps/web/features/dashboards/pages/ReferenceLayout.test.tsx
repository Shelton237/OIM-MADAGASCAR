import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, type RequestHandler } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { MapRenderer } from "../lib/context";
import { PROJECT_ID } from "../mocks/fixtures";
import { demoHandlers } from "../mocks/handlers";
import { essentialStrip } from "../lib/arrange";
import { KpiStrip, NationalPanel, ProfileBlock, QualityBlock } from "../widgets/blocks";
import { ProjectDashboards } from "./DashboardsPage";
import { DefaultBlocks } from "./DefaultBlocks";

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

/** The blocks the summary dashboard no longer shows, as the collection and flows screens render them. */
function setupMoved(locale: "fr" | "en" = "fr", extra: RequestHandler[] = []) {
  server.use(...extra, ...demoHandlers());
  return renderWithProviders(
    <DefaultBlocks projectId={PROJECT_ID}>
      {(a, indicators) => {
        const kept = essentialStrip(a, indicators);
        return (
          <>
            <KpiStrip a={{ ...a, strip: a.strip.filter((w) => !kept.includes(w)) }} reference={a.strip} />
            <NationalPanel a={a} />
            <QualityBlock a={a} />
            <ProfileBlock a={a} />
          </>
        );
      }}
    </DefaultBlocks>,
    { user: ANALYST, locale },
  );
}

describe("situation brief above the default dashboard", () => {
  it("states the alerts first, then the headline figure with its weekly trend, then freshness and validation", async () => {
    setup();
    const brief = await screen.findByRole("region", { name: "La situation en bref" });
    const lines = await waitFor(() => {
      const items = within(brief).getAllByRole("listitem");
      expect(items).toHaveLength(3);
      return items;
    });
    expect(lines[0]).toHaveTextContent("2 alertes ouvertes, dont 1 critique.");
    expect(lines[0]).toHaveAttribute("data-level", "critical");
    expect(lines[1]).toHaveTextContent(/Voyageurs observés : 34[\s\u202f\u00a0]546 sur la période\./);
    expect(lines[1]).toHaveTextContent(/Sur les 7 derniers jours, en baisse de 2[\s\u202f\u00a0]% par rapport aux 7 jours précédents\./);
    expect(lines[2]).toHaveTextContent(/Données à jour au .+, validées à 82[\s\u202f\u00a0]%\./);
  });

  it("is written in English too", async () => {
    setup(undefined, "en");
    const brief = await screen.findByRole("region", { name: "The situation at a glance" });
    expect(await within(brief).findByText("2 open alerts, of which 1 critical.")).toBeInTheDocument();
    expect(await within(brief).findByText(/Travellers observed: 34,546 over the period\./)).toBeInTheDocument();
  });

  it("leaves the screen while the dashboard is being edited", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByRole("region", { name: "La situation en bref" });
    await u.click(await screen.findByRole("button", { name: "Modifier" }));
    expect(screen.queryByRole("region", { name: "La situation en bref" })).not.toBeInTheDocument();
  });
});

describe("reference layout of the default dashboard", () => {
  it("keeps the four essential key figures, with their sub-titles and a pictogram", async () => {
    setup();
    const strip = await screen.findByRole("region", { name: "Chiffres clés" });
    await within(strip).findByText(/34[\s\u202f\u00a0]546/);
    expect(await within(strip).findByText("cumul au 02/06")).toBeInTheDocument();
    expect(await within(strip).findByText(/1[\s\u202f\u00a0]157 femmes · 43 %/)).toBeInTheDocument();
    expect(await within(strip).findByText("Mahajanga · Boeny")).toBeInTheDocument();
    expect(await within(strip).findByText("1 critique")).toBeInTheDocument();
    expect(within(strip).getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Voyageurs observés", "Points de suivi actifs", "Entretiens réalisés", "Alertes ouvertes"]);
    expect(within(strip).queryByText("Entrées")).not.toBeInTheDocument();
  });

  it("links to the screens that hold the detail, and shows the recent activity only to readers of the audit log", async () => {
    setup();
    const nav = await screen.findByRole("navigation", { name: "Vues détaillées" });
    expect(within(nav).getByRole("link", { name: "Ouvrir la carte complète" })).toHaveAttribute("href", "/map");
    expect(within(nav).getByRole("link", { name: "Flux et analyses détaillés" })).toHaveAttribute("href", "/fmp");
    expect(within(nav).getByRole("link", { name: "Qualité des données et collecte" })).toHaveAttribute("href", "/collection");
    // The analyst may not read the audit log: no activity block, and the blocks moved away are not drawn here.
    expect(screen.queryByRole("heading", { name: "Activité récente" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Qualité des données" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Madagascar - vue nationale/ })).not.toBeInTheDocument();
  });

  it("moved: the other key figures keep their sub-titles, their base and the delta over seven days", async () => {
    const queries: URLSearchParams[] = [];
    setupMoved("fr", [
      http.get("*/api/analytics/query", ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        return undefined;
      }),
    ]);
    const strip = await screen.findByRole("region", { name: "Chiffres clés" });
    expect(await within(strip).findByText("31 % des mouvements")).toBeInTheDocument();
    expect(await within(strip).findByText(/sur 7 j/)).toBeInTheDocument();
    expect(within(strip).getByLabelText(/En baisse de 2/)).toBeInTheDocument();
    expect(within(strip).getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Entrées", "Sorties"]);
    // options.compareDays is sent to /query as compareDays, for the widget that asks for it only.
    const compared = queries.filter((q) => q.get("compareDays"));
    expect(compared.length).toBeGreaterThan(0);
    expect(compared.every((q) => q.get("compareDays") === "7" && q.get("indicatorId") === "ind-entries")).toBe(true);
  });

  it("moved: groups the movements of the day, their trend and the origins into one national panel with a provisional badge", async () => {
    setupMoved();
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

  it("moved: groups the four quality indicators under the plan title", async () => {
    setupMoved();
    const block = await screen.findByRole("region", { name: "Qualité des données" });
    expect(within(block).getByText("Plan AQD SIS 2024-2027")).toBeInTheDocument();
    expect(await within(block).findByText(/97,8/)).toBeInTheDocument();
    expect(await within(block).findByText(/91,2/)).toBeInTheDocument();
    expect(await within(block).findByText("14")).toBeInTheDocument();
    expect(await within(block).findByText("11")).toBeInTheDocument();
    for (const label of ["Complétude", "Promptitude < 24 h", "Doublons détectés", "Enregistrements sans lieu résolu"]) expect(within(block).getByText(label)).toBeInTheDocument();
  });

  it("keeps the breakdowns on the dashboard, without the age pyramid", async () => {
    setup();
    const block = await screen.findByRole("region", { name: "Profil des voyageurs" });
    expect(await within(block).findByText("69 %")).toBeInTheDocument();
    expect(within(block).getByText("Bus / taxi-brousse")).toBeInTheDocument();
    expect(within(block).queryByRole("img", { name: /15 - 30 ans/ })).not.toBeInTheDocument();
  });

  it("moved: shows the traveller profile: ring with legend, female/male split per age band, transport bars", async () => {
    setupMoved();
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

  it("drives the map with the hub of the project and the entries and exits of the last day, and keeps its layer in the URL", async () => {
    const u = userEvent.setup();
    const seen: { mode: string; hubName?: string; summary: unknown; aside: boolean; variant?: string }[] = [];
    const renderMap: MapRenderer = ({ mode, onModeChange, hubName, summary, aside, variant }) => {
      seen.push({ mode, hubName, summary, aside: Boolean(aside), variant });
      // The layer switcher lives on the map (features/map); the stub only calls back the page.
      return (
        <div data-testid="map">
          {mode}
          <button type="button" onClick={() => onModeChange?.("points")}>
            stub-points
          </button>
        </div>
      );
    };
    setup(renderMap);
    await waitFor(() => expect(seen.at(-1)).toMatchObject({ mode: "origin", hubName: "Mahajanga", summary: { entries: 269, exits: 141 }, aside: false, variant: "summary" }));
    // No duplicate switcher in the page header: the map carries it.
    expect(screen.queryByRole("group", { name: "Lecture de la carte" })).not.toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "stub-points" }));
    await waitFor(() => expect(screen.getByTestId("map")).toHaveTextContent("points"));
    expect(new URLSearchParams(window.location.search).get("mode")).toBe("points");
  });

  it("writes the sub-title from the project, the round, the zone and the last day", async () => {
    setup();
    expect(await screen.findByText(/Surveillance Mpox · Round 1 · Mahajanga, région Boeny · mardi 2 juin 2026/)).toBeInTheDocument();
  });

  it("is translated in English", async () => {
    setup(undefined, "en");
    expect(await screen.findByText("total to 06/02")).toBeInTheDocument();
    expect(await screen.findByRole("navigation", { name: "Detailed views" })).toBeInTheDocument();
  });

  it("moved: is translated in English", async () => {
    setupMoved("en");
    expect(await screen.findByRole("region", { name: "Data quality" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Madagascar - national view" })).toBeInTheDocument();
  });

  it("keeps the flat grid with its controls while the default dashboard is edited", async () => {
    const u = userEvent.setup();
    setup();
    await u.click(await screen.findByRole("button", { name: "Modifier" }));
    expect(screen.queryByRole("region", { name: "Chiffres clés" })).not.toBeInTheDocument();
    expect((await screen.findAllByRole("button", { name: /Réduire la largeur de/ })).length).toBe(18);
  });
});
