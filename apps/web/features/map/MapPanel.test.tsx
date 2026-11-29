import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { MapPanel } from "./MapPanel";
import type { GeoProvider } from "./api/types";
import type { MapCanvasProps } from "./components/MapCanvas";
import { DEMO, TIMELINE, choropleth, flows } from "./mocks/fixtures";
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

function setup(locale: "fr" | "en" = "fr", extra: { onModeChange?: (m: string) => void } = {}) {
  server.use(...mapHandlers);
  return renderWithProviders(
    <MapPanel geoProvider={geo} canvas={StubCanvas} initialLevel="district" showProvisionalBanner country="Madagascar" onModeChange={extra.onModeChange} />,
    { locale },
  );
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

  it("keeps the indicator, level and validated-only settings visible, not in a menu", async () => {
    setup();
    const toolbar = await screen.findByRole("toolbar", { name: "Réglages de la carte" });
    // The indicator picker appears only when the layer offers several indicators (the default Mpox layer has one).
    expect(within(toolbar).queryByLabelText("Indicateur")).toBeNull();
    expect(within(toolbar).getByLabelText("Niveau")).toBeVisible();
    expect(within(toolbar).getByLabelText("Données validées uniquement")).toBeVisible();
    expect(document.querySelector(".map-toolbar")?.closest("details")).toBeNull();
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

  it("opens a site with its 30-day sparkline, last submission and activity status, linked to the monitoring points screen", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await u.click(screen.getByRole("button", { name: "stub-select-site" }));
    const panel = await screen.findByRole("complementary", { name: "Détail" });
    expect(await within(panel).findByText("30 derniers jours")).toBeInTheDocument();
    // The fixture's last record is on 30/09/2026 at 09:30 UTC: silent long before the date of the test run.
    expect(within(panel).getByText(/Silencieux \(rien depuis plus de 48 h\)|Actif/)).toBeInTheDocument();
    expect(within(panel).getByText(/dernière soumission le 30\/09\/2026/)).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: "Ouvrir dans Points de suivi" });
    expect(link).toHaveAttribute("href", expect.stringContaining(DEMO.sites[0]!.id));
  });

  it("offers a sortable table as an alternative to the map, with entries, exits and a flows view", async () => {
    const u = userEvent.setup();
    setup();
    await screen.findByTestId("canvas");
    await waitFor(() => expect(lastProps?.flowLayer?.data.length).toBeGreaterThan(0));
    await u.click(screen.getByRole("button", { name: "Afficher en tableau" }));
    const table = await screen.findByRole("table");
    expect(screen.queryByTestId("canvas")).not.toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /Valeur/ })).toHaveAttribute("aria-sort", "descending");
    expect(within(table).getByRole("columnheader", { name: /Entrées/ })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: /Sorties/ })).toBeInTheDocument();
    await u.click(within(table).getByRole("button", { name: "Trier par Nom" }));
    expect(within(table).getByRole("columnheader", { name: /Nom/ })).toHaveAttribute("aria-sort", "ascending");
    await u.click(within(table).getByRole("button", { name: `Sélectionner ${DEMO.sites[0]!.name}` }));
    expect(await screen.findByRole("link", { name: "Ouvrir dans Points de suivi" })).toBeInTheDocument();

    const views = screen.getByRole("group", { name: "Contenu du tableau" });
    await u.click(within(views).getByRole("button", { name: "Flux" }));
    const flowTable = await screen.findByRole("table", { name: /Flux origine-destination/ });
    for (const col of [/Origine/, /Destination/, /Valeur/, /Variation/]) expect(within(flowTable).getByRole("columnheader", { name: col })).toBeInTheDocument();
    expect(within(flowTable).getAllByText("Autres pays").length).toBeGreaterThan(0);
    expect(within(flowTable).getAllByText(/[▲▼=] |nouveau|-/).length).toBeGreaterThan(0);

    await u.click(screen.getByRole("button", { name: "Afficher la carte" }));
    expect(await screen.findByTestId("canvas")).toBeInTheDocument();
  });

  it("moves through periods with the keyboard and switches the step with visible buttons", async () => {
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
    const steps = screen.getByRole("group", { name: "Pas" });
    expect(within(steps).getByRole("button", { name: "Jour" })).toHaveAttribute("aria-pressed", "true");
    await u.click(within(steps).getByRole("button", { name: "Semaine" }));
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "13"));
    await u.click(within(steps).getByRole("button", { name: "Mois" }));
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "2"));
  });

  it("plays the period animation at the chosen speed and stops at the end", async () => {
    const u = userEvent.setup();
    setup();
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "91"));
    await u.click(within(screen.getByRole("group", { name: "Pas" })).getByRole("button", { name: "Mois" }));
    await waitFor(() => expect(screen.getByRole("slider")).toHaveAttribute("max", "2"));
    const speed = screen.getByRole("group", { name: "Vitesse" });
    expect(within(speed).getByRole("button", { name: "Vitesse 1×" })).toHaveAttribute("aria-pressed", "true");
    await u.click(within(speed).getByRole("button", { name: "Vitesse 4×" }));
    expect(within(speed).getByRole("button", { name: "Vitesse 4×" })).toHaveAttribute("aria-pressed", "true");
    await u.click(screen.getByRole("button", { name: /Rejouer la période/ }));
    expect(screen.getByRole("button", { name: /Pause/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("slider")).toHaveValue("2"), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole("button", { name: /Rejouer la période/ })).toBeInTheDocument());
  });

  it("draws the daily entries in the slider with the alert markers", async () => {
    setup();
    await waitFor(() => expect(document.querySelector(".map-histo")).not.toBeNull());
    expect(document.querySelectorAll(".map-histo-in").length).toBeGreaterThan(80);
    expect(document.querySelectorAll(".map-histo-alert")).toHaveLength(1);
    expect(screen.getByText(/Barres : entrées au-dessus, sorties au-dessous, par période, 1 période avec alerte/)).toBeInTheDocument();
  });

  it("disables automatic playback and the particles under reduced motion", async () => {
    media(true);
    setup();
    await screen.findByRole("slider");
    await waitFor(() => expect(screen.getByRole("button", { name: /Rejouer la période/ })).toBeDisabled());
    expect(screen.getByText(/Lecture automatique désactivée/)).toBeInTheDocument();
    await waitFor(() => expect(lastProps?.flowLayer).toBeTruthy());
    expect(lastProps!.flowLayer!.particles).toBe(false);
    expect(lastProps!.reducedMotion).toBe(true);
    expect(screen.getByRole("button", { name: "Particules animées" })).toBeDisabled();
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
    expect(within(screen.getByRole("group", { name: "Map reading" })).getByRole("button", { name: "Entries-Exits" })).toBeInTheDocument();
  });
});

describe("MapPanel, layer switcher on the map", { timeout: 20000 }, () => {
  it("offers five readings with accessible names, origins first, and reports the choice to the host", async () => {
    const u = userEvent.setup();
    const onModeChange = vi.fn();
    setup("fr", { onModeChange });
    const bar = await screen.findByRole("group", { name: "Lecture de la carte" });
    const names = within(bar).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Origines", "Destinations", "Entrées-Sorties", "Alertes", "Points actifs"]);
    expect(within(bar).getByRole("button", { name: "Origines" })).toHaveAttribute("aria-pressed", "true");

    // Origins: entries only, drawn on the fixed scale of the period.
    await waitFor(() => expect(lastProps?.flowLayer?.data.length).toBeGreaterThan(0));
    expect(new Set(lastProps!.flowLayer!.data.map((d) => d.direction))).toEqual(new Set(["in"]));
    expect(lastProps!.flowLayer!.scaleMax).toBe(flows({ day: TIMELINE.end, step: "day", level: "district", direction: "in", validatedOnly: false }).scaleMax);
    expect(lastProps!.flowLayer!.abroad).toEqual([{ key: "MG-AUTRES-PAYS", label: "Autres pays", anchor: [43.4, -12.9] }]);

    await u.click(within(bar).getByRole("button", { name: "Entrées-Sorties" }));
    expect(onModeChange).toHaveBeenLastCalledWith("both");
    await waitFor(() => expect(new Set(lastProps!.flowLayer!.data.map((d) => d.direction))).toEqual(new Set(["in", "out"])));
    expect(await screen.findByText("Entrées et sorties de Mahajanga")).toBeInTheDocument();
    expect(screen.getByText("Entrées (trait plein)")).toBeInTheDocument();
    expect(screen.getByText("Sorties (tirets)")).toBeInTheDocument();

    await u.click(within(bar).getByRole("button", { name: "Alertes" }));
    await waitFor(() => expect(lastProps!.flowLayer).toBeNull());
    expect(Object.values(lastProps!.states).every((s) => s.slot === 0)).toBe(true);
    expect(Object.values(lastProps!.states).some((s) => s.alert > 0)).toBe(true);

    await u.click(within(bar).getByRole("button", { name: "Points actifs" }));
    await waitFor(() => expect(lastProps!.states).toEqual({}));
    expect(lastProps!.unitLabels).toBe(false);
    expect(onModeChange).toHaveBeenLastCalledWith("points");
  });

  it("toggles the animated particles", async () => {
    const u = userEvent.setup();
    setup();
    const toggle = await screen.findByRole("button", { name: "Particules animées" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(lastProps?.flowLayer?.particles).toBe(true));
    await u.click(toggle);
    await waitFor(() => expect(lastProps!.flowLayer!.particles).toBe(false));
  });
});

describe("MapPanel, hover cards and arcs", { timeout: 20000 }, () => {
  it("gives a region its entries, exits, share of the total and change against the previous day", async () => {
    setup();
    await waitFor(() => expect(lastProps?.flowLayer?.data.length).toBeGreaterThan(0));
    const fin = flows({ day: TIMELINE.end, step: "day", level: "district", direction: "in", validatedOnly: false });
    // A unit whose pairs are all above the minimal cell size (otherwise its total is not given).
    const code = fin.items.map((i) => i.originCode!).find((c) => fin.items.filter((i) => i.originCode === c).every((i) => i.value !== null))!;
    expect(code).toBeTruthy();
    await waitFor(() => expect(lastProps!.tooltipFor({ kind: "unit", id: code })?.rows.some((r) => r.label === "Entrées vers Mahajanga")).toBe(true));
    const card = lastProps!.tooltipFor({ kind: "unit", id: code })!;
    expect(card.title).toBe(DEMO.districts.find((d) => d.code === code)!.name);
    expect(card.subtitle).toBe("30/09/2026");
    const entries = card.rows.find((r) => r.label === "Entrées vers Mahajanga")!;
    expect(entries.value).toMatch(/du total$/);
    expect(entries.note ?? "").toMatch(/^(▲ \+|▼ -|▼ −|= )\d+[\s\u202f\u00a0]?% vs jour précédent$|^nouveau/);
    expect(card.rows.some((r) => r.label === "Sorties depuis Mahajanga")).toBe(true);
  });

  it("names an arc with origin, destination, volume, share and the signed change", async () => {
    setup();
    await waitFor(() => expect(lastProps?.flowLayer).toBeTruthy());
    const label = lastProps!.flowLayer!.describe({ direction: "in", fromName: "Boeny", toName: "Mahajanga", value: 1234, previous: 1143 });
    expect(label).toMatch(/^Boeny → Mahajanga : 1[\s\u202f\u00a0]234 \([\d\s\u202f\u00a0]+%\) · ▲ \+8[\s\u202f\u00a0]?% vs jour précédent$/);
    expect(lastProps!.flowLayer!.describe({ direction: "in", fromName: "A", toName: "B", value: 10, previous: 0 })).toMatch(/· nouveau/);
  });
});

describe("MapPanel, legend and map share one classification", { timeout: 20000 }, () => {
  it("prints the numeric bounds of the very classes that colour the units", async () => {
    setup();
    const legend = await screen.findByRole("region", { name: "Légende" });
    const list = await within(legend).findByRole("list", { name: "Légende" });
    await waitFor(() => expect(Object.values(lastProps?.states ?? {}).some((s) => s.slot > 0)).toBe(true));
    const swatches = [...list.querySelectorAll<HTMLElement>(".map-swatch[data-slot]")].map((el) => Number(el.dataset.slot));
    const classes = within(list).getAllByRole("listitem").filter((li) => li.getAttribute("aria-label")?.startsWith("Classe"));
    expect(classes).toHaveLength(swatches.length);
    const bounds = classes.map((li) => {
      const m = /de (.+) à (.+)$/.exec(li.getAttribute("aria-label") ?? "")!;
      const num = (s: string) => Number(s.replace(/[\s\u202f\u00a0]/g, "").replace(",", "."));
      return [num(m[1]!), num(m[2]!)] as const;
    });
    const data = choropleth({ indicatorId: "mpox-cases", day: TIMELINE.end, step: "day", validatedOnly: false, level: "district" });
    for (const item of data.items) {
      if (item.value === null) continue;
      const k = bounds.findIndex(([from, to], i) => item.value! >= from && (i === bounds.length - 1 ? item.value! <= to : item.value! < to));
      expect(k, item.unitCode).toBeGreaterThanOrEqual(0);
      expect(lastProps!.states[item.unitCode]!.slot, item.unitCode).toBe(swatches[k]);
    }
    // Flow width samples and point shapes are explained too.
    expect(within(legend).getByLabelText(/Épaisseur des flux \(échelle fixe sur la période\)/)).toBeInTheDocument();
    expect(within(legend).getByText("Aéroport")).toBeInTheDocument();
    expect(within(legend).getByText("Port")).toBeInTheDocument();
    expect(within(legend).getByText("Gare routière")).toBeInTheDocument();
  });
});

describe("MapPanel, appearance of the mockup", { timeout: 20000 }, () => {
  it("shows the flow caption, priority note, hub inset with the four sites and the play bar summary", async () => {
    const u = userEvent.setup();
    server.use(...mapHandlers);
    renderWithProviders(<MapPanel geoProvider={geo} canvas={StubCanvas} country="Madagascar" initialLevel="region" />);
    expect(await screen.findByText("Flux d'origine vers Mahajanga")).toBeInTheDocument();
    expect(screen.getByText(/Régions prioritaires en pointillé/)).toBeInTheDocument();
    expect(screen.getByText(/découpage indicatif/)).toBeInTheDocument();
    const inset = await screen.findByRole("complementary", { name: "Encart : points de suivi de Mahajanga" });
    for (const site of DEMO.sites) expect(within(inset).getByText(site.name)).toBeInTheDocument();
    expect(within(inset).getByRole("button", { name: "Zoomer la carte sur Mahajanga" })).toBeInTheDocument();
    await u.click(within(inset).getByRole("button", { name: `${DEMO.sites[2]!.name} : ouvrir le détail` }));
    expect(await screen.findByRole("link", { name: "Ouvrir dans Points de suivi" })).toHaveAttribute("href", expect.stringContaining(DEMO.sites[2]!.id));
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
    expect(lastProps!.flowLayer).toBeNull();
  });
});

describe("MapPanel, play bar figures", { timeout: 20000 }, () => {
  it("recomputes entries and exits for the day shown by the slider and labels them with its date", async () => {
    // Reduced motion: the figures change at once instead of counting up (useAnimatedNumber).
    media(true);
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

  it("limits the flows to one monitoring point from the site filter, opens its detail, and gives all the points back", async () => {
    const asked: (string | null)[] = [];
    setup();
    server.use(
      http.get("*/api/analytics/map/flows", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("siteId"));
        return undefined;
      }),
    );
    const site = await screen.findByLabelText("Site");
    expect(site).toHaveValue("");
    await userEvent.selectOptions(site, DEMO.sites[0]!.id);
    await waitFor(() => expect(asked).toContain(DEMO.sites[0]!.id));
    // View of the point: its passages, entries and exits, and its main flows.
    const panel = screen.getByRole("complementary", { name: "Détail" });
    expect(await within(panel).findByText("Principaux flux")).toBeInTheDocument();
    expect(within(panel).getByText("Passages")).toBeInTheDocument();
    await userEvent.selectOptions(site, "");
    await waitFor(() => expect(asked.at(-1)).toBeNull());
    expect(within(panel).queryByText("Principaux flux")).not.toBeInTheDocument();
  });
  it("filters the flows by transport mode when the flow records carry it, and says so when they do not", async () => {
    const asked: (string | null)[] = [];
    const available = true;
    setup();
    server.use(
      http.get("*/api/analytics/map/flows", ({ request }) => {
        const q = new URL(request.url).searchParams;
        asked.push(q.get("transport"));
        const base = flows({ day: q.get("day") ?? TIMELINE.end, step: "day", level: "district", direction: q.get("direction") === "out" ? "out" : "in", validatedOnly: false });
        const modes = available ? [{ key: "bus", label: "Bus" }, { key: "boat", label: "Bateau" }] : [];
        return HttpResponse.json({ ...base, transport: { configured: true, available, modes, selected: q.get("transport") } });
      }),
    );
    const transport = await screen.findByLabelText("Moyen de transport (flux)");
    expect(transport).toBeEnabled();
    expect(transport).toHaveValue("");
    expect(asked.every((mode) => mode === null)).toBe(true);
    await userEvent.selectOptions(transport, "boat");
    await waitFor(() => expect(asked).toContain("boat"));
    await userEvent.selectOptions(transport, "");
    await waitFor(() => expect(asked.at(-1)).toBeNull());
  });

  it("shows the transport filter as unavailable, with the reason, when the flow form does not record the mode", async () => {
    setup();
    server.use(
      http.get("*/api/analytics/map/flows", ({ request }) => {
        const q = new URL(request.url).searchParams;
        const base = flows({ day: q.get("day") ?? TIMELINE.end, step: "day", level: "district", direction: q.get("direction") === "out" ? "out" : "in", validatedOnly: false });
        return HttpResponse.json({ ...base, transport: { configured: true, available: false, modes: [], selected: null } });
      }),
    );
    const transport = await screen.findByLabelText("Moyen de transport (flux)");
    expect(transport).toBeDisabled();
    expect(transport).toHaveAccessibleDescription("Non relevé dans le formulaire des flux de ce projet.");
  });
  it("filters only the direction whose records carry the transport mode, and says that the other one is not filtered", async () => {
    const asked: [string | null, string | null][] = [];
    setup();
    server.use(
      http.get("*/api/analytics/map/flows", ({ request }) => {
        const q = new URL(request.url).searchParams;
        const direction = q.get("direction") === "out" ? "out" : "in";
        asked.push([direction, q.get("transport")]);
        const base = flows({ day: q.get("day") ?? TIMELINE.end, step: "day", level: "district", direction, validatedOnly: false });
        const available = direction === "in";
        return HttpResponse.json({ ...base, transport: { configured: true, available, modes: available ? [{ key: "bus", label: "Bus" }] : [], selected: q.get("transport") } });
      }),
    );
    const transport = await screen.findByLabelText("Moyen de transport (flux)");
    await waitFor(() => expect(transport).toHaveAccessibleDescription("S'applique aux entrées seulement : le formulaire des sorties ne relève pas le transport."));
    expect(transport).toBeEnabled();
    await userEvent.selectOptions(transport, "bus");
    await waitFor(() => expect(asked).toContainEqual(["in", "bus"]));
    // The exits are never asked with the filter: the server would refuse it.
    expect(asked.filter(([direction, mode]) => direction === "out" && mode !== null)).toEqual([]);
  });
});