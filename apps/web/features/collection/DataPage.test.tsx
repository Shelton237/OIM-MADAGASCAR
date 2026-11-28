import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { DataPage } from "./DataPage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/collection",
  useSearchParams: () => new URLSearchParams(""),
}));

const base = { formId: "f0000000-0000-4000-8000-000000000001", form: "FMR synthetic", siteId: "s1", siteCode: "PS-01", site: "Point 1", observedOn: "2026-03-01", receivedVia: "webhook", completeness: null, delayHours: null, locationLabel: null, datasetId: null, datasetCode: null };
const ITEMS = [
  { ...base, id: "a0000000-0000-4000-8000-000000000001", koboId: "1001", submittedAt: "2026-03-01T08:00:00Z", state: "received", qualityFlags: ["event_time_from_submission"] },
  { ...base, id: "a0000000-0000-4000-8000-000000000002", koboId: "1002", submittedAt: "2026-03-01T09:00:00Z", state: "unresolved", qualityFlags: [], siteId: null, siteCode: null, site: null, locationLabel: "Lieu Inconnu Sud" },
  { ...base, id: "a0000000-0000-4000-8000-000000000003", koboId: null, submittedAt: "2026-03-01T10:00:00Z", state: "to_check", qualityFlags: ["range:personnes"], datasetId: "d0000000-0000-4000-8000-000000000001", datasetCode: "LOT-1" },
];

function mockData(queries: URLSearchParams[] = []) {
  server.use(
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
    http.get("*/api/core/periods", () => HttpResponse.json({ items: [] })),
    http.get("*/api/ingestion/connector", () =>
      HttpResponse.json({ status: "ok", baseUrl: "https://kobo.example.org", authStatus: "ok", tokenLast4: "abcd", restServiceActive: true, lastSubmissionAt: null, lastWebhookAt: "2026-03-01T10:00:00Z", lastCatchupAt: "2026-03-01T10:05:00Z", catchUpIntervalMin: 15 }),
    ),
    http.get("*/api/ingestion/quarantine", () => HttpResponse.json({ items: [], total: 2 })),
    http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [] })),
    http.get("*/api/ingestion/runs", () => HttpResponse.json({ items: [], total: 0 })),
    http.get("*/api/ingestion/submissions", ({ request }) => {
      const q = new URL(request.url).searchParams;
      queries.push(q);
      const state = q.get("state");
      const items = state ? ITEMS.filter((i) => i.state === state) : ITEMS;
      return HttpResponse.json({ items, total: items.length, forms: [{ id: base.formId, name: base.form, count: 3, attention: 2, unresolvedPlaces: 1 }], summary: { total: 3, attention: 2, unresolvedPlaces: 1, lastSubmittedAt: "2026-03-01T10:00:00Z" } });
    }),
    http.get("*/api/analytics/sites", () => HttpResponse.json({ items: [{ id: "s1", shortName: "PS-01", name: { fr: "Point 1", en: "Point 1" } }] })),
    http.get("*/api/analytics/*", () => HttpResponse.json({ items: [] })),
  );
}

describe("Data and collection", () => {
  it("shows what was received for the project, its reception state, and the detail of a submission without any answer", async () => {
    mockData();
    const { container } = renderWithProviders(<DataPage />, { user: ADMIN, withContext: true });
    expect(await screen.findByRole("heading", { level: 1, name: "Données et collecte" })).toBeInTheDocument();
    const tiles = within(container.querySelector(".data-tiles") as HTMLElement);
    const tile = (label: string) => tiles.getByText(label).closest("li") as HTMLElement;
    await waitFor(() => expect(within(tile("Soumissions reçues")).getByText("3")).toBeInTheDocument());
    expect(within(tile("À examiner")).getByText("2")).toBeInTheDocument();
    expect(within(tile("Lieux non résolus")).getByText("1")).toBeInTheDocument();

    const table = within(await screen.findByRole("table", { name: "Soumissions reçues pour le projet" }));
    const row = (reference: string) => within(table.getByRole("rowheader", { name: reference }).closest("tr") as HTMLElement);
    // An informational flag is not an anomaly: the quality stays good.
    expect(row("1001").getByText("Bonne")).toBeInTheDocument();
    expect(row("1001").getByText("Reçue")).toBeInTheDocument();
    expect(row("1002").getByText("Lieu non résolu")).toBeInTheDocument();
    // Without a KoBo number the reference is the start of the platform identifier.
    expect(row("a0000000").getByText("À vérifier")).toBeInTheDocument();
    expect(row("a0000000").getByText("À examiner")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Consulter la soumission 1002" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Soumission 1002" }));
    expect(dialog.getByText("Lieu Inconnu Sud")).toBeInTheDocument();
    expect(dialog.getByText("Pas encore dans un lot")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Résoudre les lieux non reconnus" })).toHaveAttribute("href", "/admin/geo");

    // Supervision of the chain, for an administrator.
    expect(screen.getByText(/Connexion KoBo :/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voir le journal de collecte" })).toHaveAttribute("href", "#data-journal");
  });

  it("filters the list on the server and goes back to the first page, leaving the figures of the project untouched", async () => {
    const queries: URLSearchParams[] = [];
    mockData(queries);
    const { container } = renderWithProviders(<DataPage />, { user: ADMIN, withContext: true });
    await screen.findByRole("table", { name: "Soumissions reçues pour le projet" });
    await userEvent.selectOptions(screen.getByLabelText("Statut"), "unresolved");
    await waitFor(() => expect(queries.some((q) => q.get("state") === "unresolved" && q.get("offset") === "0" && q.get("projectId") === PROJECT.id)).toBe(true));
    await waitFor(() => expect(screen.queryByRole("rowheader", { name: "1001" })).not.toBeInTheDocument());
    expect(screen.getByRole("rowheader", { name: "1002" })).toBeInTheDocument();
    // Sorting is done by the server too: ascending on the first click, descending on the second.
    await userEvent.click(screen.getByRole("button", { name: /Référence/ }));
    await waitFor(() => expect(queries.some((q) => q.get("sort") === "reference_asc" && q.get("state") === "unresolved")).toBe(true));
    expect(screen.getByRole("columnheader", { name: /Référence/ })).toHaveAttribute("aria-sort", "ascending");
    await userEvent.click(screen.getByRole("button", { name: /Référence/ }));
    await waitFor(() => expect(queries.some((q) => q.get("sort") === "reference_desc")).toBe(true));
    const tiles = within(container.querySelector(".data-tiles") as HTMLElement);
    expect(within(tiles.getByText("Soumissions reçues").closest("li") as HTMLElement).getByText("3")).toBeInTheDocument();
    // No answer and no free text of a submission is ever requested by this screen.
    expect(queries.every((q) => !q.has("individual"))).toBe(true);
  });

  it("hides the KoBo supervision and the log from a user who may not read them, and keeps the submissions", async () => {
    mockData();
    renderWithProviders(<DataPage />, { user: ANALYST, withContext: true });
    expect(await screen.findByRole("rowheader", { name: "1001" })).toBeInTheDocument();
    expect(screen.queryByText(/Connexion KoBo :/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Voir le journal de collecte" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ouvrir les réglages KoBo" })).not.toBeInTheDocument();
    expect(screen.getByText("L'état détaillé de la connexion KoBo est réservé aux administrateurs.")).toBeInTheDocument();
  });
});
