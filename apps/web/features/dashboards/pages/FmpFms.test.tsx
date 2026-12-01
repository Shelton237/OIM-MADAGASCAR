import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { PROJECT_ID } from "../mocks/fixtures";
import { dashboardsHandlers } from "../mocks/handlers";
import { ProjectFmp } from "./FmpPage";
import { ProjectFms } from "./FmsPage";

// Page-level tests mount many queries; give them headroom when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 6000 });

vi.mock("@/features/dashboards/charts/EChart", () => ({
  EChart: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

beforeEach(() => window.history.replaceState(null, "", "/"));

describe("ProjectFmp (02 Points de suivi)", () => {
  it("lists sites from the API, shows KPIs, share tables and the profile with accessible labels", async () => {
    server.use(...dashboardsHandlers());
    renderWithProviders(<ProjectFmp projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByRole("heading", { level: 1, name: "Points de suivi des flux (FMP)" })).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Point de suivi" });
    const chips = within(group).getAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual(["Aéroport", "Gare"]);
    expect(chips[0]).toHaveAttribute("aria-pressed", "true");

    expect(await screen.findByText("Total des entrées")).toBeInTheDocument();
    expect(screen.getByText(/2 points actifs/)).toBeInTheDocument();
    // Suppressed cell and low sample warning (R-NF-13).
    expect(await screen.findByText("Région Alpha")).toBeInTheDocument();
    expect(screen.getAllByText("< 5").length).toBeGreaterThan(0);
    expect(await screen.findByText("Échantillon faible (20 entretiens)")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "Femmes 38 %, hommes 62 %" }).length).toBeGreaterThan(0);
    // Silent collection and unresolved geocoding are written, not only coloured.
    // Units come from Intl (non-breaking space in French).
    expect(await screen.findByText(/il y a \d+\s(min|h|j)/)).toBeInTheDocument();
    expect(screen.getByText(/1 libellé à résoudre/)).toBeInTheDocument();
    // Every card is timestamped.
    expect((await screen.findAllByText(/Données au/)).length).toBeGreaterThan(3);
  });

  it("keeps the selected site in the URL and reloads the data for it", async () => {
    const asked: string[] = [];
    server.use(
      http.get("*/api/analytics/sites/:id/kpis", ({ params }) => {
        asked.push(String(params.id));
        return HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, dailyAverageObserved: 1, entriesTotal: 1, exitsTotal: 1, entriesShare: 50 });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    renderWithProviders(<ProjectFmp projectId={PROJECT_ID} />, { user: ANALYST });
    await u.click(await screen.findByRole("button", { name: "Gare" }));
    await waitFor(() => expect(asked).toContain("s2"));
    expect(window.location.search).toBe("?site=s2");
  });

  it("shows the empty state when no site is configured", async () => {
    server.use(http.get("*/api/analytics/sites", () => HttpResponse.json({ items: [] })), ...dashboardsHandlers());
    renderWithProviders(<ProjectFmp projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByText("Aucun point de suivi n'est configuré pour ce projet.")).toBeInTheDocument();
  });
});

describe("ProjectFms (03 Enquete sante)", () => {
  it("builds the cards from the API questions, with no hard-coded wording", async () => {
    server.use(...dashboardsHandlers());
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByRole("heading", { level: 2, name: "Canal d'information" })).toBeInTheDocument();
    expect(screen.getByText("Radio")).toBeInTheDocument();
    expect(screen.getByText("60 %")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Comportements et facteurs de risque" })).toBeInTheDocument();
    // Yes/no donut carries the value in its accessible name.
    expect(screen.getByRole("img", { name: "Connaît le signalement : oui 46 %, non 54 %" })).toBeInTheDocument();
    // Base is displayed.
    expect(screen.getAllByText("Base : 120 répondants").length).toBeGreaterThan(0);
    // Small base: values hidden.
    const small = screen.getByRole("region", { name: "Question à petit effectif" });
    expect(within(small).getByText("Effectif insuffisant pour être affiché")).toBeInTheDocument();
    expect(await screen.findByText("Enquête test · 120 répondants")).toBeInTheDocument();
  });

  it("switches a card between bars and a table", async () => {
    server.use(...dashboardsHandlers());
    const u = userEvent.setup();
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST });
    const card = await screen.findByRole("region", { name: "Canal d'information" });
    await u.click(within(card).getByRole("button", { name: "Afficher en tableau" }));
    expect(within(card).getByRole("table")).toBeInTheDocument();
    expect(within(card).getByText("72")).toBeInTheDocument();
  });

  it("applies the site filter to every request and to the URL", async () => {
    const sites: (string | null)[] = [];
    const summarySites: (string | null)[] = [];
    server.use(
      http.get("*/api/analytics/survey/:id/questions", ({ request }) => {
        sites.push(new URL(request.url).searchParams.get("siteId"));
        return HttpResponse.json({ items: [] });
      }),
      http.get("*/api/analytics/survey/:id/summary", ({ request }) => {
        summarySites.push(new URL(request.url).searchParams.get("siteId"));
        return HttpResponse.json({ form: { name: { fr: "Enquête test", en: "Test survey" } }, respondentCount: 12, asOf: "2026-06-02T05:00:00Z", provisionalShare: 0 });
      }),
      ...dashboardsHandlers(),
    );
    const u = userEvent.setup();
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST });
    await u.click(await screen.findByRole("button", { name: "Gare" }));
    await waitFor(() => expect(sites).toContain("s2"));
    await waitFor(() => expect(summarySites).toContain("s2"));
    expect(window.location.search).toBe("?site=s2");
    expect(screen.getByRole("button", { name: "Gare" })).toHaveAttribute("aria-pressed", "true");
  });

  it("explains when no survey is linked to the project", async () => {
    server.use(http.get("*/api/analytics/survey", () => HttpResponse.json({ items: [] })), ...dashboardsHandlers());
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST });
    expect(await screen.findByText("Aucune enquête n'est associée à ce projet.")).toBeInTheDocument();
  });

  it("renders in English", async () => {
    server.use(...dashboardsHandlers());
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST, locale: "en" });
    expect(await screen.findByRole("heading", { level: 2, name: "Information channel" })).toBeInTheDocument();
    expect(screen.getByText("Social media")).toBeInTheDocument();
    expect(screen.getByText("All points")).toBeInTheDocument();
  });
});

describe("round in focus (the round filters the figures, it is not only displayed)", () => {
  const ROUND_1 = { id: "r1", label: "Round 1", from: "2026-01-01", to: "2026-01-31" };
  const ROUND_2 = { id: "r2", label: "Round 2", from: "2026-02-01", to: "2026-02-28" };
  const dates = (request: Request) => {
    const q = new URL(request.url).searchParams;
    return `${q.get("from")}..${q.get("to")}`;
  };

  it("asks the monitoring point figures for the dates of the round, and other dates for another round", async () => {
    const asked: string[] = [];
    server.use(
      http.get("*/api/analytics/sites/:id/kpis", ({ request }) => {
        asked.push(dates(request));
        return HttpResponse.json({ asOf: "2026-03-16T08:30:00Z", provisionalShare: 0, dailyAverageObserved: 1, entriesTotal: 1, exitsTotal: 1, entriesShare: 50 });
      }),
      ...dashboardsHandlers(),
    );
    const first = renderWithProviders(<ProjectFmp projectId={PROJECT_ID} round={ROUND_1} />, { user: ANALYST });
    await waitFor(() => expect(asked).toContain("2026-01-01..2026-01-31"));
    expect(await screen.findByText(/Round 1 : 1 janvier - 31 janvier 2026/)).toBeInTheDocument();
    first.unmount();
    renderWithProviders(<ProjectFmp projectId={PROJECT_ID} round={ROUND_2} />, { user: ANALYST });
    await waitFor(() => expect(asked).toContain("2026-02-01..2026-02-28"));
    expect(await screen.findByText(/Round 2 : 1 février - 28 février 2026/)).toBeInTheDocument();
  });

  it("asks the survey for the dates of the round, and says so on the screen", async () => {
    const asked: string[] = [];
    server.use(
      http.get("*/api/analytics/survey/:id/summary", ({ request }) => {
        asked.push(dates(request));
        return HttpResponse.json({ form: { name: { fr: "Enquête test", en: "Test survey" } }, respondentCount: 12, asOf: "2026-06-02T05:00:00Z", provisionalShare: 0 });
      }),
      ...dashboardsHandlers(),
    );
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} round={ROUND_2} />, { user: ANALYST });
    await waitFor(() => expect(asked).toContain("2026-02-01..2026-02-28"));
    expect(await screen.findByText(/Round 2 : 1 février - 28 février 2026/)).toBeInTheDocument();
  });

  it("states that no round filter applies when all rounds are selected", async () => {
    const asked: string[] = [];
    server.use(
      http.get("*/api/analytics/survey/:id/summary", ({ request }) => {
        asked.push(dates(request));
        return HttpResponse.json({ form: { name: { fr: "Enquête test", en: "Test survey" } }, respondentCount: 12, asOf: "2026-06-02T05:00:00Z", provisionalShare: 0 });
      }),
      ...dashboardsHandlers(),
    );
    renderWithProviders(<ProjectFms projectId={PROJECT_ID} />, { user: ANALYST });
    await waitFor(() => expect(asked).toContain("null..null"));
    expect(await screen.findByText(/Tous les rounds : aucun filtre de round/)).toBeInTheDocument();
  });
});
