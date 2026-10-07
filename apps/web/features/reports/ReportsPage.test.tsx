import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { ReportsPage } from "./ReportsPage";

const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] };

const TEMPLATES = [
  { id: "tpl1", name: "Rapport narratif", format: "docx", version: 1, active: true, placeholders: [{ key: "overview", title: "Apercu", kind: "generated" }] },
  { id: "tpl2", name: "Annexe de donnees", format: "xlsx", version: 2, active: true, placeholders: [] },
];

interface Seen {
  reports: unknown[];
  runs: unknown[];
}

function mockReports(ai = { allowed: false, enabled: false, provider: null as string | null, model: null as string | null }): Seen {
  const seen: Seen = { reports: [], runs: [] };
  mockContext();
  server.use(
    http.get("*/api/integrations/report-templates", () => HttpResponse.json({ items: TEMPLATES })),
    http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [] })),
    http.get("*/api/core/datasets/summary", () => HttpResponse.json({ states: [{ state: "provisional", datasets: 1, submissions: 25 }, { state: "validated", datasets: 1, submissions: 75 }], avgDaysIngestToPublish: null })),
    http.get("*/api/integrations/ai-settings", () => HttpResponse.json(ai)),
    http.post("*/api/integrations/ai-payload", () => HttpResponse.json({ provider: "OpenAI-compatible", model: "m1", payload: { indicators: [{ code: "arrivals", value: 12 }] } })),
    http.post("*/api/integrations/reports", async ({ request }) => {
      seen.reports.push(await request.json());
      return HttpResponse.json({ id: "rep1", projectId: PROJECT.id, templateId: "tpl1", title: "t" }, { status: 201 });
    }),
    http.post("*/api/integrations/reports/rep1/runs", async ({ request }) => {
      seen.runs.push(await request.json());
      return HttpResponse.json({ id: "run1" }, { status: 201 });
    }),
    http.get("*/api/integrations/reports/rep1/runs", () =>
      HttpResponse.json({
        items: [
          {
            id: "run1",
            reportId: "rep1",
            status: "succeeded",
            createdAt: "2026-03-01T10:00:00Z",
            author: "Bob Analyst",
            parameters: { period: { start: "2026-01-01", end: "2026-01-31", label: "Round 1", type: "custom" }, states: ["validated", "published"], locale: "fr", templateName: "Rapport narratif" },
            provisionalShare: null,
            files: [{ format: "docx", name: "rapport.docx" }],
            error: null,
          },
        ],
      }),
    ),
    http.get("*/api/integrations/reports/rep1/sections", () => HttpResponse.json({ items: [{ key: "overview", title: "Apercu", kind: "generated", hasData: true, aiDraftStatus: null }] })),
    http.get("*/api/integrations/reports/rep1/preview", () =>
      HttpResponse.json({ key: "overview", title: "Apercu", blocks: [{ type: "text", parts: [{ text: "Total : " }, { text: "1 234", computed: true }] }], aiDraft: null }),
    ),
  );
  return seen;
}

async function fillPeriod() {
  await screen.findByLabelText("Round ou période");
  await userEvent.clear(screen.getByLabelText("Round ou période"));
  await userEvent.type(screen.getByLabelText("Round ou période"), "Round 1");
  await userEvent.type(screen.getByLabelText("Début"), "2026-01-01");
  await userEvent.type(screen.getByLabelText("Fin"), "2026-01-31");
}

beforeEach(() => {
  // each test registers its own handlers
});

describe("ReportsPage", () => {
  it("keeps export disabled and says why until the period is filled", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await screen.findByLabelText("Round ou période");
    const word = screen.getByRole("button", { name: "Exporter en Word" });
    expect(word).toBeDisabled();
    expect(screen.getByText(/Renseignez le round et les dates/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /PDF/ })).not.toBeInTheDocument();
  });

  it("creates the report and starts a deterministic generation with validated data only by default", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await screen.findByRole("button", { name: "Exporter en Word" });
    await fillPeriod();
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Word" }));
    await waitFor(() => expect(seen.runs).toHaveLength(1));
    expect(seen.reports[0]).toMatchObject({ templateId: "tpl1", parameters: { states: ["validated", "published"] } });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    expect(screen.getByText(/Aperçu indicatif/)).toBeInTheDocument();
    expect(screen.queryByText("Brouillon : données provisoires")).not.toBeInTheDocument();
  });

  it("uses the Excel template for the Excel export", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await screen.findByRole("button", { name: "Exporter en Excel" });
    await fillPeriod();
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Excel" }));
    await waitFor(() => expect(seen.reports[0]).toMatchObject({ templateId: "tpl2" }));
  });

  it("flags provisional data explicitly when the user includes it", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await userEvent.click(await screen.findByLabelText("Inclure les données provisoires"));
    expect(await screen.findByText(/Brouillon : données provisoires/)).toBeInTheDocument();
    expect(screen.getByTestId("data-state-banner")).toBeInTheDocument();
  });

  it("shows the AI as disabled for a project that does not allow it", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("Désactivée pour ce projet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Activée" })).not.toBeInTheDocument();
  });

  it("asks for confirmation and lets the user inspect the payload before enabling the AI", async () => {
    mockReports({ allowed: true, enabled: false, provider: "OpenAI-compatible", model: "m1" });
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await fillPeriod();
    const toggle = await screen.findByRole("button", { name: "Désactivée" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Seules des valeurs agrégées/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Voir la charge utile" }));
    expect(await screen.findByText(/"arrivals"/)).toBeInTheDocument();
  });

  it("shows an empty state when no template is available", async () => {
    mockReports();
    server.use(http.get("*/api/integrations/report-templates", () => HttpResponse.json({ items: [] })));
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText(/Aucun modèle de rapport/)).toBeInTheDocument();
  });
});
