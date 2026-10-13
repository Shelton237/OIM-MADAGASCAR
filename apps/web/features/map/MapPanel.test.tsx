import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { MapPanel } from "./MapPanel";
import type { GeoProvider } from "./api/types";
import type { MapCanvasProps } from "./components/MapCanvas";
import { DEMO, TIMELINE } from "./mocks/fixtures";
import { mapHandlers } from "./mocks/handlers";

const geo: GeoProvider = {
  getMeta: async () => ({ provisional: true, source: "Demo boundaries", vintage: "demo-2026", levels: ["region", "district"] }),
  getSource: async () => ({ kind: "geojson", data: { type: "FeatureCollection", features: [] } }),
  getUnits: async (level) =>
    (level === "region" ? DEMO.regions : DEMO.districts).map((u) => ({
      code: u.code,
      name: u.name,
      priority: "priority" in u ? (u.priority as boolean) : undefined,
      centroid: u.centroid,
      bbox: [u.centroid[0] - 0.4, u.centroid[1] - 0.4, u.centroid[0] + 0.4, u.centroid[1] + 0.4] as [number, number, number, number],
    })),
};

let lastProps: MapCanvasProps | null = null;
function StubCanvas(props: MapCanvasProps) {
  lastProps = props;
  return (
    <div role="group" aria-label={props.ariaLabel} data-testid="canvas" data-focus={props.focusCode ?? ""}>
      <button onClick={() => props.onSelect({ kind: "unit", code: DEMO.alertDistrictCode })}>stub-select-alert-district</button>
      <button onClick={() => props.onSelect({ kind: "site", id: DEMO.sites[0]!.id })}>stub-select-site</button>
      <button onClick={() => props.onAction({ type: "focusNext" })}>stub-focus-next</button>
      <button onClick={() => props.onAction({ type: "select" })}>stub-enter</button>
    </div>
  );
}

function media(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function setup(locale: "fr" | "en" = "fr") {
  server.use(...mapHandlers);
  return renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} initialLevel="district" showProvisionalBanner country="Madagascar" />, { locale });
}

beforeEach(() => {
  lastProps = null;
  media(false);
});

describe("MapPanel", { timeout: 20000 }, () => {
  it("shows the map with title, thematic layers, numbered legend, source and provisional banner", async () => {
    setup();
    expect(await screen.findByRole("heading", { name: "Carte des flux - Madagascar" })).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Couche thématique" });
    expect(within(group).getByRole("button", { name: "Mpox" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "Déplacements" })).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByTestId("canvas")).toBeInTheDocument();
    const legend = await screen.findByRole("region", { name: "Légende" });
    expect(await within(legend).findByRole("list", { name: "Légende" })).toBeInTheDocument();
    expect(within(legend).getByText(/Limites administratives : Demo boundaries, demo-2026/)).toBeInTheDocument();
    expect(within(legend).getByText(/Jeu de limites provisoire/)).toBeInTheDocument();
    expect(within(legend).getByText("Pas de donnée")).toBeInTheDocument();
    expect(await screen.findByText(/de données provisoires/)).toBeInTheDocument();
    await waitFor(() => expect(lastProps!.badges.some((b) => b.id === DEMO.alertDistrictCode && b.kind === "unit")).toBe(true));
  });

  it("opens the side panel with trend, latest observations, records, breakdown by state and last update", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await u.click(screen.getByRole("button", { name: "stub-select-alert-district" }));
    const panel = await screen.findByRole("complementary", { name: "Détail" });
    expect(await within(panel).findByText("Tendance")).toBeInTheDocument();
    expect(within(panel).getByText("Dernières observations")).toBeInTheDocument();
    expect(within(panel).getByText("Enregistrements")).toBeInTheDocument();
    expect(within(panel).getByText("Répartition par état")).toBeInTheDocument();
    expect(within(panel).getByText(/Dernière mise à jour/)).toBeInTheDocument();
    expect(within(panel).getByRole("img", { name: /Évolution de/ })).toBeInTheDocument();
    await u.click(within(panel).getByRole("button", { name: "Fermer le détail" }));
    expect(await screen.findByText(/vue nationale/)).toBeInTheDocument();
  });

  it("links a site detail to the monitoring points screen", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await u.click(screen.getByRole("button", { name: "stub-select-site" }));
    const link = await screen.findByRole("link", { name: "Ouvrir dans Points de suivi" });
    expect(link).toHaveAttribute("href", expect.stringContaining(DEMO.sites[0]!.id));
  });

  it("offers a sortable table as an alternative to the map, with the same selection", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await u.click(screen.getByRole("button", { name: "Afficher en tableau" }));
    const table = await screen.findByRole("table");
    expect(screen.queryByTestId("canvas")).not.toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /Valeur/ })).toHaveAttribute("aria-sort", "descending");
    await u.click(within(table).getByRole("button", { name: "Trier par Nom" }));
    expect(within(table).getByRole("columnheader", { name: /Nom/ })).toHaveAttribute("aria-sort", "ascending");
    await u.click(within(table).getByRole("button", { name: `Sélectionner ${DEMO.sites[0]!.name}` }));
    expect(await screen.findByRole("link", { name: "Ouvrir dans Points de suivi" })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Afficher la carte" }));
    expect(await screen.findByTestId("canvas")).toBeInTheDocument();
  });

  it("moves through periods with the keyboard and switches the step", async () => {
    const u = userEvent.setup();
    setup();
    const slider = await screen.findByRole("slider");
    await waitFor(() => expect(slider).toHaveAttribute("max", "91"));
    expect(slider).toHaveValue("91");
    expect(slider.getAttribute("aria-valuetext")).toMatch(/mercredi 30 septembre 2026/);
    slider.focus();
    await u.keyboard("{ArrowLeft}");
    expect(slider).toHaveValue("90");
    await u.keyboard("{PageDown}");
    expect(slider).toHaveValue("83");
    await u.keyboard("{Home}");
    expect(slider).toHaveValue("0");
    await u.selectOptions(screen.getByLabelText("Pas"), "week");
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "13"));
    await u.selectOptions(screen.getByLabelText("Pas"), "month");
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "2"));
  });

  it("plays the period animation and stops at the end", async () => {
    const u = userEvent.setup();
    setup();
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "91"));
    await u.selectOptions(screen.getByLabelText("Pas"), "month");
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "2"));
    await u.selectOptions(screen.getByLabelText("Vitesse"), "4");
    await u.click(screen.getByRole("button", { name: /Rejouer la période/ }));
    expect(screen.getByRole("button", { name: /Pause/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("slider")).toHaveValue("2"), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole("button", { name: /Rejouer la période/ })).toBeInTheDocument());
  });

  it("disables automatic playback under reduced motion", async () => {
    media(true);
    setup();
    await screen.findByRole("slider");
    await waitFor(() => expect(screen.getByRole("button", { name: /Rejouer la période/ })).toBeDisabled());
    expect(screen.getByText(/Lecture automatique désactivée/)).toBeInTheDocument();
  });

  it("switches the thematic layer and its indicator", async () => {
    const u = userEvent.setup();
    setup("en");
    await screen.findByTestId("canvas");
    expect(screen.getByLabelText("Indicator")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Déplacements" }));
    await waitFor(() => expect(screen.queryByLabelText("Indicator")).not.toBeInTheDocument());
    expect(screen.getByRole("option", { name: /Commune/ })).toBeDisabled();
  });

  it("walks through areas with the keyboard model", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await u.click(screen.getByRole("button", { name: "stub-focus-next" }));
    await waitFor(() => expect(screen.getByTestId("canvas").getAttribute("data-focus")).not.toBe(""));
    await u.click(screen.getByRole("button", { name: "stub-enter" }));
    expect(await screen.findByRole("button", { name: "Fermer le détail" })).toBeInTheDocument();
  });

  it("shows an error with retry when layers cannot be loaded", async () => {
    server.use(http.get("*/api/analytics/map/layers", () => HttpResponse.json({}, { status: 500 })));
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/La carte/);
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("renders in English", async () => {
    setup("en");
    expect(await screen.findByRole("heading", { name: "Flow map - Madagascar" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Show as table" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "National view" })).toBeInTheDocument();
  });
});

describe("MapPanel, appearance of the mockup", { timeout: 20000 }, () => {
  it("shows the flow caption, priority note, hub inset with the four sites and the play bar summary", async () => {
    server.use(...mapHandlers);
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} country="Madagascar" />);
    expect(await screen.findByText("Flux d'origine vers Mahajanga")).toBeInTheDocument();
    expect(screen.getByText(/Régions prioritaires en pointillé/)).toBeInTheDocument();
    expect(screen.getByText(/découpage indicatif/)).toBeInTheDocument();
    const inset = await screen.findByRole("complementary", { name: "Encart : points de suivi de Mahajanga" });
    for (const site of DEMO.sites) expect(within(inset).getByText(site.name)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rejouer la période" })).toBeInTheDocument();
    // Labelled with the date of the displayed period (the last day of the timeline), never with "today".
    expect(await screen.findByText(/^30\/09\/2026 : /)).toBeInTheDocument();
  });

  it("shows entries and exits when the host provides them, and no choropleth in points mode", async () => {
    server.use(...mapHandlers);
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} mode="points" summary={{ entries: 269, exits: 141 }} />);
    expect(await screen.findByText("30/09/2026 : 269 entrées · 141 sorties")).toBeInTheDocument();
    expect(await screen.findByText("Points de suivi", { selector: ".map-legend-caption" })).toBeInTheDocument();
    await waitFor(() => expect(lastProps).not.toBeNull());
    expect(lastProps!.states).toEqual({});
    expect(lastProps!.unitLabels).toBe(false);
  });
});

describe("MapPanel, play bar figures", { timeout: 20000 }, () => {
  it("recomputes entries and exits for the day shown by the slider and labels them with its date", async () => {
    server.use(...mapHandlers);
    const daily: Record<string, Record<string, number>> = { obs: { "2026-09-29": 50, "2026-09-30": 410 }, in: { "2026-09-29": 30, "2026-09-30": 269 } };
    server.use(
      http.get("*/api/analytics/map/timeline", ({ request }) => {
        const values = daily[new URL(request.url).searchParams.get("indicator") ?? ""] ?? {};
        return HttpResponse.json({ ...TIMELINE, valueByPeriod: Object.entries(values).map(([date, value]) => ({ date, value })) });
      }),
    );
    const u = userEvent.setup();
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} summary={{ entries: 1, exits: 1, indicators: { total: "obs", entries: "in" } }} />);
    expect(await screen.findByText("30/09/2026 : 269 entrées · 141 sorties")).toBeInTheDocument();
    const slider = screen.getByLabelText("Période affichée");
    slider.focus();
    await u.keyboard("{ArrowLeft}");
    expect(await screen.findByText("29/09/2026 : 30 entrées · 20 sorties")).toBeInTheDocument();
  });
});

describe("MapPanel, country name", { timeout: 20000 }, () => {
  it("turns a country code into the country name in the title", async () => {
    server.use(...mapHandlers);
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} country="MG" />);
    expect(await screen.findByRole("heading", { name: "Carte des flux - Madagascar" })).toBeInTheDocument();
  });
});

void vi;
