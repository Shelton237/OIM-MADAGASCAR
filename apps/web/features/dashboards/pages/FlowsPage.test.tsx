import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { FlowsOverview } from "../api/endpoints";
import { PROJECT_ID } from "../mocks/fixtures";
import { dashboardsHandlers } from "../mocks/handlers";
import { ProjectFlows } from "./FlowsPage";

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 6000 });

beforeEach(() => window.history.replaceState(null, "", "/flows"));

const shown = (value: number) => ({ value, suppressed: false });
const hidden = { value: null, suppressed: true };
const OVERVIEW: FlowsOverview = {
  from: "2026-03-02",
  to: "2026-03-29",
  asOf: "2026-03-30T08:00:00Z",
  provisionalShare: 0,
  minCount: 5,
  configured: { observed: true, entries: true, exits: true, transport: true },
  totals: { observed: shown(12480), entries: shown(7000), exits: shown(5480) },
  weekly: [
    { key: "entries", label: { fr: "Entrées", en: "Entries" }, points: [{ x: "2026-03-02", y: 1300 }, { x: "2026-03-09", y: 1450 }] },
    { key: "exits", label: { fr: "Sorties", en: "Exits" }, points: [{ x: "2026-03-02", y: 950 }, { x: "2026-03-09", y: 1100 }] },
  ],
  transport: { asOf: "2026-03-30T08:00:00Z", provisionalShare: 0, base: 420, minCount: 5, rows: [{ key: "bus", label: { fr: "Bus", en: "Bus" }, count: 290, share: 69 }, { key: "boat", label: { fr: "Bateau", en: "Boat" }, count: 130, share: 31 }] },
  sites: [
    { id: "s1", code: "PS-01", name: "Aéroport", type: "point_of_entry", passages: shown(9000), entries: shown(5000), exits: shown(4000), share: 72.1 },
    { id: "s2", code: null, name: "Gare", type: null, passages: shown(3480), entries: shown(2000), exits: shown(1480), share: 27.9 },
  ],
};

function mockOverview(body: FlowsOverview = OVERVIEW, asked: URLSearchParams[] = []) {
  server.use(
    http.get("*/api/analytics/flows-overview", ({ request }) => {
      asked.push(new URL(request.url).searchParams);
      return HttpResponse.json(body);
    }),
    ...dashboardsHandlers(),
  );
}

describe("Flows and analyses (09)", () => {
  it("shows the totals, the weeks, the transport modes and each point, with a way to its detail and to the map", async () => {
    mockOverview();
    const { container } = renderWithProviders(<ProjectFlows projectId={PROJECT_ID} projectName="Mobilité Boeny" />, { user: ANALYST });
    expect(await screen.findByRole("heading", { level: 1, name: "Flux et analyses" })).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector(".flows-tiles")).not.toBeNull());
    const tiles = within(container.querySelector(".flows-tiles") as HTMLElement);
    const tile = async (label: string) => (await tiles.findByText(label)).closest("li") as HTMLElement;
    expect(await tile("Passages observés")).toHaveTextContent(/12\s480/);
    expect(await tile("Entrées")).toHaveTextContent(/7\s000/);
    expect(await tile("Sorties")).toHaveTextContent(/5\s480/);

    // The weekly chart has a text alternative; the transport modes show their share and their base.
    expect(screen.getByRole("heading", { level: 2, name: "Entrées et sorties par semaine" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Entrées et sorties par semaine" })).toBeInTheDocument();
    const transport = within(screen.getByRole("heading", { level: 2, name: "Distribution des modes de transport" }).closest("section") as HTMLElement);
    expect(transport.getByText("69 %")).toBeInTheDocument();
    expect(transport.getByText("Base : 420 réponses")).toBeInTheDocument();

    const table = within(screen.getByRole("table", { name: "Passages, entrées et sorties par point de suivi" }));
    const row = (name: RegExp) => within(table.getByRole("rowheader", { name }).closest("tr") as HTMLElement);
    expect(row(/Aéroport/).getByText("Point d'entrée")).toBeInTheDocument();
    expect(row(/Aéroport/).getByText(/72,1\s%/)).toBeInTheDocument();
    expect(row(/Aéroport/).getByRole("link", { name: "Aéroport" })).toHaveAttribute("href", "/fmp?site=s1");
    expect(row(/Gare/).getByText("Non précisé")).toBeInTheDocument();

    // The three screens of the section, the survey and the map are one click away.
    const tabs = within(screen.getByRole("navigation", { name: "Flux et analyses" }));
    expect(tabs.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Flux de mobilité", "/flows"], ["Points de suivi", "/fmp"], ["Enquêtes", "/fms"]]);
    expect(screen.getByRole("link", { name: "Accéder à l'enquête santé (FMS)" })).toHaveAttribute("href", "/fms");
    expect(screen.getByRole("link", { name: "Explorer la carte" })).toHaveAttribute("href", "/map");
    expect(screen.getByRole("note")).toHaveTextContent(/Période analysée : Du 2 mars 2026 au 29 mars 2026/);
    expect(screen.getByRole("note")).toHaveTextContent("Projet : Mobilité Boeny");
  });

  it("asks the server for one point and for the round in focus, and keeps the point in the address", async () => {
    const asked: URLSearchParams[] = [];
    mockOverview(OVERVIEW, asked);
    renderWithProviders(<ProjectFlows projectId={PROJECT_ID} projectName="Mobilité Boeny" round={{ id: "r1", label: "Round 2", from: "2026-03-01", to: "2026-03-31" }} />, { user: ANALYST });
    await waitFor(() => expect(asked.some((q) => q.get("from") === "2026-03-01" && q.get("to") === "2026-03-31" && q.get("siteId") === null)).toBe(true));
    const site = await screen.findByLabelText("Point de suivi");
    await waitFor(() => expect(within(site).getByRole("option", { name: "Gare routière de test" })).toBeInTheDocument());
    await userEvent.selectOptions(site, "s2");
    await waitFor(() => expect(asked.some((q) => q.get("siteId") === "s2" && q.get("projectId") === PROJECT_ID)).toBe(true));
    expect(window.location.search).toBe("?site=s2");
    expect(screen.getByRole("note")).toHaveTextContent("Round : Round 2");
  });

  it("says that a figure is hidden or not configured instead of showing a zero", async () => {
    mockOverview({
      ...OVERVIEW,
      configured: { observed: false, entries: true, exits: false, transport: false },
      totals: { observed: hidden, entries: hidden, exits: null },
      weekly: [],
      transport: { asOf: "2026-03-30T08:00:00Z", provisionalShare: 0, base: 0, minCount: 5, rows: [] },
      sites: [{ id: "s1", code: "PS-01", name: "Aéroport", type: "other", passages: hidden, entries: hidden, exits: null, share: null }],
    });
    const { container } = renderWithProviders(<ProjectFlows projectId={PROJECT_ID} projectName="Mobilité Boeny" />, { user: ANALYST });
    await waitFor(() => expect(container.querySelector(".flows-tiles")).not.toBeNull());
    const tiles = within(container.querySelector(".flows-tiles") as HTMLElement);
    expect((await tiles.findByText("Entrées")).closest("li")).toHaveTextContent("Masqué (effectif inférieur à 5)");
    expect(tiles.getByText("Sorties").closest("li")).toHaveTextContent("Non configuré");
    expect(screen.getByText("Aucune entrée ni sortie sur cette période.")).toBeInTheDocument();
    expect(screen.getByText("Le projet n'a pas d'indicateur de moyen de transport.")).toBeInTheDocument();
    const table = within(screen.getByRole("table", { name: "Passages, entrées et sorties par point de suivi" }));
    expect(table.getAllByText("< 5")).toHaveLength(2);
    expect(table.getByText("Non configuré")).toBeInTheDocument();
    expect(screen.getByText("Les parts ne sont pas affichées : au moins un point a un effectif inférieur à 5.")).toBeInTheDocument();
  });
});
