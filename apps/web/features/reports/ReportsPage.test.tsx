import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { ReportsPage } from "./ReportsPage";

const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] };

const TEMPLATES = [
  { id: "tpl1", name: "Rapport narratif", format: "docx", version: 1, active: true, placeholders: [{ key: "overview", title: "Apercu", kind: "generated" }], sections: [{ key: "overview", title: "Apercu", kind: "generated" }] },
  { id: "tpl2", name: "Annexe de donnees", format: "xlsx", version: 2, active: true, placeholders: [] },
];

interface Seen {
  existing: unknown[];
  reports: unknown[];
  runs: unknown[];
}

function mockReports(
  ai = { allowed: false, enabled: false, provider: null as string | null, model: null as string | null },
  capabilities = { pdf: false, mail: true },
): Seen {
  const seen: Seen = { existing: [], reports: [], runs: [] };
  mockContext([{ id: "r1", label: "Round 1", from: "2026-01-01", to: "2026-01-31" }]);
  server.use(
    http.get("*/api/integrations/report-settings", () => HttpResponse.json({ templates: [], ai: { provider: null }, capabilities })),
    http.get("*/api/integrations/report-templates", () => HttpResponse.json({ items: TEMPLATES })),
    http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [] })),
    http.get("*/api/core/datasets/summary", () => HttpResponse.json({ states: [{ state: "provisional", datasets: 1, submissions: 25 }, { state: "validated", datasets: 1, submissions: 75 }], avgDaysIngestToPublish: null })),
    http.get("*/api/integrations/ai-settings", () => HttpResponse.json(ai)),
    http.post("*/api/integrations/ai-payload", () => HttpResponse.json({ provider: "OpenAI-compatible", model: "m1", payload: { indicators: [{ code: "arrivals", value: 12 }] } })),
    http.get("*/api/integrations/reports", () => HttpResponse.json({ items: seen.existing })),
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
      HttpResponse.json({
        key: "overview",
        title: "Apercu",
        kind: "generated",
        index: 1,
        total: 1,
        footer: "1 / 1",
        runningTitle: "Madagascar - Suivi",
        provisional: false,
        dataState: { states: ["validated", "published"], provisional: false, dataAsOf: null, submissions: 75 },
        blocks: [
          { type: "heading", text: "Apercu" },
          { type: "text", parts: [{ text: "Total : " }, { text: "1 234", computed: true, source: "arrivals (national)" }] },
          {
            type: "figure",
            kind: "line",
            caption: "FIGURE 1",
            alt: "Flux",
            summary: "Entrees et sorties",
            series: [
              { key: "in", label: "Entrees", points: [{ x: "2026-03-02", y: 10 }, { x: "2026-03-03", y: 20 }] },
              { key: "out", label: "Sorties", points: [{ x: "2026-03-02", y: 5 }, { x: "2026-03-03", y: 8 }] },
            ],
          },
          { type: "figure", kind: "bars", caption: "FIGURE 2", alt: "Canaux", summary: "Canaux", bars: [{ key: "a", label: "Radio", value: 38, display: "38 %" }] },
        ],
        aiDraft: null,
      }),
    ),
  );
  return seen;
}

async function pickRound() {
  const select = await screen.findByLabelText("Round");
  await waitFor(() => expect(within(select).getByRole("option", { name: "Round 1" })).toBeInTheDocument());
  return select;
}

beforeEach(() => {
  // each test registers its own handlers
});

describe("ReportsPage", () => {
  it("keeps export disabled and says why when the round has no dates, and has no separate date fields", async () => {
    mockReports();
    server.use(http.get("*/api/core/periods", () => HttpResponse.json({ items: [{ id: "r1", label: "Round 1" }] })));
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await pickRound();
    expect(screen.getByRole("button", { name: "Exporter en Word" })).toBeDisabled();
    expect(screen.getAllByText(/Choisissez un round daté/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Début")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Exporter en PDF" })).toBeDisabled();
  });

  it("chooses no round by itself when the project has several: nothing is created until the user picks one", async () => {
    const seen = mockReports();
    server.use(
      http.get("*/api/core/periods", () =>
        HttpResponse.json({
          items: [
            { id: "r1", label: "Round 1", from: "2026-01-01", to: "2026-01-31" },
            { id: "r2", label: "Round 2", from: "2026-02-01", to: "2026-02-28" },
          ],
        }),
      ),
    );
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    const select = await screen.findByLabelText("Round");
    await waitFor(() => expect(within(select).getByRole("option", { name: "Round 2" })).toBeInTheDocument());
    expect(within(select).getByRole("option", { name: "Choisissez un round" })).toBeInTheDocument();
    expect(select).toHaveValue("");
    expect(screen.getAllByText(/Choisissez un round daté/).length).toBeGreaterThan(0);
    expect(seen.reports).toHaveLength(0);
    await userEvent.selectOptions(select, "r2");
    await waitFor(() => expect(seen.reports).toHaveLength(1));
    expect(seen.reports[0]).toMatchObject({ parameters: { period: { start: "2026-02-01", end: "2026-02-28", label: "Round 2" } } });
  });

  it("shows the preview of the first section on opening, with one report created and no file generated", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(screen.getByText("Madagascar - Suivi")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Flux/ })).toBeInTheDocument();
    expect(screen.getByText("38 %")).toBeInTheDocument();
    expect(screen.getByText("Base : lots validés et publiés (75 soumissions)")).toBeInTheDocument();
    expect(seen.reports).toHaveLength(1);
    expect(seen.reports[0]).toMatchObject({ templateId: "tpl1", parameters: { period: { start: "2026-01-01", end: "2026-01-31" }, states: ["validated", "published"] } });
    expect(seen.runs).toHaveLength(0);
    await waitFor(() => expect(screen.getByRole("button", { name: "Exporter en PDF" })).toBeEnabled());
    expect(screen.queryByText(/Générez le rapport/)).not.toBeInTheDocument();
  });

  it("reuses the existing report of the same template and period instead of creating another", async () => {
    const seen = mockReports();
    seen.existing = [
      {
        id: "rep1",
        projectId: PROJECT.id,
        templateId: "tpl1",
        title: "t",
        parameters: { period: { start: "2026-01-01", end: "2026-01-31", label: "Round 1", type: "custom" }, states: ["validated", "published"], locale: "fr" },
      },
    ];
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    expect(seen.reports).toHaveLength(0);
  });

  it("starts a deterministic generation on the same report when exporting", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Word" }));
    await waitFor(() => expect(seen.runs).toHaveLength(1));
    expect(seen.reports).toHaveLength(1);
  });

  it("says when the exported file is ready and links to it", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Word" }));
    expect(await screen.findByText("Rapport prêt")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Télécharger rapport.docx" })).toHaveAttribute("href", expect.stringContaining("/report-runs/run1/download"));
  });

  it("lists the generated version in the history after an export", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Word" }));
    expect(await screen.findByText("Rapport prêt")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Historique des versions" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("link", { name: "Télécharger rapport.docx" })).toBeInTheDocument();
    expect(within(dialog).getByText(/Bob Analyst · Word/)).toBeInTheDocument();
    expect(within(dialog).queryByText("Aucune version générée.")).not.toBeInTheDocument();
  });

  it("lists the versions of every project, each with its project and report", async () => {
    mockReports();
    server.use(
      http.get("*/api/integrations/report-runs", () =>
        HttpResponse.json({
          items: [
            {
              id: "run9",
              reportId: "rep9",
              status: "succeeded",
              createdAt: "2026-03-02T10:00:00Z",
              author: "Alice Admin",
              parameters: { period: { start: "2026-02-01", end: "2026-02-28", label: "Round 2", type: "custom" }, states: ["validated"], locale: "fr", templateName: "Bulletin" },
              provisionalShare: null,
              files: [{ format: "docx", name: "bulletin.docx" }],
              error: null,
              reportTitle: "Bulletin mensuel",
              projectName: "Autre projet",
            },
          ],
          total: 3,
        }),
      ),
    );
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await userEvent.click(await screen.findByRole("button", { name: "Tous les rapports générés" }));
    const dialog = await screen.findByRole("dialog", { name: "Tous les rapports générés" });
    expect(await within(dialog).findByText("Autre projet")).toBeInTheDocument();
    expect(within(dialog).getByText(/Bulletin mensuel/)).toBeInTheDocument();
    expect(within(dialog).getByText("Les 1 versions les plus récentes, sur 3.")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Télécharger bulletin.docx" })).toHaveAttribute("href", expect.stringContaining("/report-runs/run9/download"));
  });

  it("states the data basis including provisional batches when they are included", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await userEvent.click(await screen.findByLabelText("Inclure les données provisoires"));
    expect(await screen.findByText("Base : tous les lots, y compris provisoires (75 soumissions)")).toBeInTheDocument();
  });

  it("loads another report when provisional data is included, since the parameters change", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Inclure les données provisoires"));
    await waitFor(() => expect(seen.reports).toHaveLength(2));
    expect(seen.reports[1]).toMatchObject({ parameters: { states: expect.arrayContaining(["provisional"]) } });
  });

  it("offers French, English and Malagasy as report language, starting with the interface language (ADR-0030)", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    const select = screen.getByLabelText("Langue du rapport");
    expect(select).toHaveValue("fr");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Français", "Anglais", "Malagasy"]);
    expect(seen.reports[0]).toMatchObject({ parameters: { locale: "fr" } });
    // Another language is another report: its drafts and files are written in that language.
    await userEvent.selectOptions(select, "mg");
    await waitFor(() => expect(seen.reports).toHaveLength(2));
    expect(seen.reports[1]).toMatchObject({ parameters: { locale: "mg", period: { start: "2026-01-01" } } });
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Word" }));
    await waitFor(() => expect(seen.runs).toHaveLength(1));
    expect(seen.runs[0]).toMatchObject({ parameters: { locale: "mg" } });
  });

  it("asks the catalogue and the sample templates in the report language", async () => {
    mockReports();
    const asked: string[] = [];
    server.use(
      http.get("*/api/integrations/report-catalog", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("locale") ?? "");
        return HttpResponse.json({ locale: "mg", indicatorsKnown: true, groups: [{ key: "meta", items: [{ tag: "project.name", snippet: "{project.name}", label: "Anaran'ny tetikasa" }] }] });
      }),
    );
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Langue du rapport"), "mg");
    await userEvent.click(screen.getByRole("button", { name: "Champs disponibles" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Anaran'ny tetikasa")).toBeInTheDocument();
    expect(asked).toEqual(["mg"]);
    expect(within(dialog).getByRole("link", { name: "Télécharger un modèle d'exemple" })).toHaveAttribute("href", expect.stringContaining("locale=mg"));
    // The interface itself stays in the interface language.
    expect(within(dialog).getByRole("heading", { name: "Champs disponibles pour les modèles" })).toBeInTheDocument();
  });

  it("uses the Excel template for the Excel export", async () => {
    const seen = mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await pickRound();
    await waitFor(() => expect(screen.getByRole("button", { name: "Exporter en Excel" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Exporter en Excel" }));
    await waitFor(() => expect(seen.reports.some((r) => (r as { templateId: string }).templateId === "tpl2")).toBe(true));
  });

  it("flags provisional data explicitly when the user includes it", async () => {
    mockReports();
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    await userEvent.click(await screen.findByLabelText("Inclure les données provisoires"));
    expect(await screen.findByText(/Le rapport portera la mention/)).toBeInTheDocument();
    expect(await screen.findByText("Brouillon : données provisoires", { exact: true })).toBeInTheDocument();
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
    await pickRound();
    const toggle = await screen.findByRole("button", { name: "Désactivée" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Seules des valeurs agrégées/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Voir la charge utile" }));
    expect(await screen.findByText(/"arrivals"/)).toBeInTheDocument();
  });

  describe("AI draft with numbers absent from the payload", () => {
    const preview = (unverifiedNumbers: string[]) => ({
      key: "overview",
      title: "Apercu",
      kind: "generated",
      index: 1,
      total: 1,
      footer: "1 / 1",
      runningTitle: "Madagascar - Suivi",
      provisional: false,
      dataState: { states: ["validated", "published"], provisional: false, dataAsOf: null, submissions: 75 },
      blocks: [{ type: "text", parts: [{ text: "Total : " }, { text: "1 234", computed: true }] }],
      aiDraft: { text: "Les arrivées atteignent 41 200 personnes.", model: "m1", generatedAt: "2026-03-01T10:00:00Z", status: "pending", checks: { unverifiedNumbers } },
    });

    function mockDraft(unverifiedNumbers: string[]) {
      const reviews: unknown[] = [];
      mockReports({ allowed: true, enabled: true, provider: "ai.example.org", model: "m1" });
      server.use(
        http.get("*/api/integrations/reports/rep1/preview", () => HttpResponse.json(preview(unverifiedNumbers))),
        http.patch("*/api/integrations/reports/rep1/sections/overview/ai-draft", async ({ request }) => {
          reviews.push(await request.json());
          return HttpResponse.json(preview(unverifiedNumbers));
        }),
      );
      return reviews;
    }

    it("shows a visible warning and asks for confirmation before accepting", async () => {
      const reviews = mockDraft(["41 200", "12,8 %"]);
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      const warning = await screen.findByTestId("ai-unverified");
      expect(warning).toHaveTextContent("Chiffres à vérifier : 41 200, 12,8 %");
      expect(warning.closest("[role='note']")).not.toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Accepter" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(/absents des données envoyées : 41 200, 12,8 %/)).toBeInTheDocument();
      expect(reviews).toHaveLength(0);
      await userEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
      expect(reviews).toHaveLength(0);
      await userEvent.click(screen.getByRole("button", { name: "Accepter" }));
      await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Accepter quand même" }));
      await waitFor(() => expect(reviews).toEqual([{ action: "accept" }]));
    });

    it("accepts directly when every number comes from the payload", async () => {
      const reviews = mockDraft([]);
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      await userEvent.click(await screen.findByRole("button", { name: "Accepter" }));
      await waitFor(() => expect(reviews).toEqual([{ action: "accept" }]));
      expect(screen.queryByTestId("ai-unverified")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  describe("layout of the reference mock-up", () => {
    it("shows the period of the round and the data included in the filter bar", async () => {
      mockReports();
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      expect(await screen.findByText("1 234")).toBeInTheDocument();
      const bar = screen.getByRole("group", { name: "Paramètres" });
      expect(within(bar).getByLabelText("Round")).toHaveValue("r1");
      expect(within(bar).getByText(/1\sjanv\.\s2026.*31\sjanv\.\s2026/)).toBeInTheDocument();
      expect(screen.queryByText("Données provisoires incluses")).not.toBeInTheDocument();
      await userEvent.click(screen.getByLabelText("Inclure les données provisoires"));
      expect(await screen.findByText("Données provisoires incluses")).toBeInTheDocument();
    });

    it("names the template, links to the validation screen and keeps distribution reachable", async () => {
      mockReports();
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      expect(await screen.findByText("1 234")).toBeInTheDocument();
      const prep = screen.getByRole("region", { name: "Préparation" });
      expect(within(prep).getByText("Rapport narratif")).toBeInTheDocument();
      expect(within(prep).getByRole("link", { name: "Voir la validation" })).toHaveAttribute("href", "/validation");
      expect(within(screen.getByRole("region", { name: "Diffusion" })).getByRole("button", { name: "Programmer / Diffuser" })).toBeEnabled();
      expect(screen.getByRole("region", { name: /Assistance à la rédaction/ })).toBeInTheDocument();
    });

    it("moves from one section to the next, and shows them all with the complete preview", async () => {
      mockReports();
      const two = [
        { key: "overview", title: "Apercu", kind: "generated", hasData: true, aiDraftStatus: null },
        { key: "method", title: "Methode", kind: "template", hasData: true, aiDraftStatus: null },
      ];
      server.use(
        http.get("*/api/integrations/reports/rep1/sections", () => HttpResponse.json({ items: two })),
        http.get("*/api/integrations/reports/rep1/preview", ({ request }) => {
          const key = new URL(request.url).searchParams.get("section") ?? "";
          return HttpResponse.json({
            key,
            title: key,
            kind: "generated",
            index: 1,
            total: 2,
            footer: null,
            runningTitle: null,
            provisional: false,
            dataState: { states: ["validated", "published"], provisional: false, dataAsOf: null, submissions: 75 },
            blocks: [{ type: "text", parts: [{ text: `Contenu ${key}` }] }],
            aiDraft: null,
          });
        }),
      );
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      expect(await screen.findByText("Contenu overview")).toBeInTheDocument();
      expect(screen.queryByText("Contenu method")).not.toBeInTheDocument();
      expect(screen.getByText("Section 1 sur 2")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Section précédente" })).toBeDisabled();

      await userEvent.click(screen.getByRole("button", { name: "Section suivante" }));
      expect(await screen.findByText("Contenu method")).toBeInTheDocument();
      expect(screen.queryByText("Contenu overview")).not.toBeInTheDocument();
      expect(screen.getByText("Section 2 sur 2")).toBeInTheDocument();

      const full = screen.getByRole("button", { name: "Aperçu complet" });
      expect(full).toHaveAttribute("aria-pressed", "false");
      await userEvent.click(full);
      expect(full).toHaveAttribute("aria-pressed", "true");
      expect(await screen.findByText("Contenu overview")).toBeInTheDocument();
      expect(screen.getByText("Contenu method")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Section suivante" })).not.toBeInTheDocument();

      // Choosing a section in the list goes back to that section alone.
      await userEvent.click(within(screen.getByRole("list", { name: "Sections" })).getByRole("button", { name: /Apercu/ }));
      await waitFor(() => expect(screen.queryByText("Contenu method")).not.toBeInTheDocument());
      expect(full).toHaveAttribute("aria-pressed", "false");
    });
  });

  it("shows an empty state when no template is available", async () => {
    mockReports();
    server.use(http.get("*/api/integrations/report-templates", () => HttpResponse.json({ items: [] })));
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText(/Aucun modèle de rapport/)).toBeInTheDocument();
  });

  it("asks the server for a PDF copy of the Word file when the conversion service is configured", async () => {
    const seen = mockReports(undefined, { pdf: true, mail: true });
    renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("1 234")).toBeInTheDocument();
    const pdf = screen.getByRole("button", { name: "Exporter en PDF" });
    await waitFor(() => expect(pdf).toBeEnabled());
    await userEvent.click(pdf);
    await waitFor(() => expect(seen.runs).toHaveLength(1));
    expect(seen.runs[0]).toMatchObject({ pdf: true, parameters: { period: { start: "2026-01-01" } } });
    expect(seen.reports[0]).toMatchObject({ templateId: "tpl1" });
  });

  describe("scheduled distribution", () => {
    type View = {
      reportId: string;
      templateFormat: "docx";
      distribution: Record<string, unknown> | null;
      nextRunAt: string | null;
      eligible: boolean;
      provisional?: boolean;
      capabilities: { pdf: boolean; mail: boolean };
    };
    function mockDistribution(opts: { pdf?: boolean; deliveries?: unknown[]; provisional?: boolean } = {}) {
      const calls = { puts: [] as unknown[], posts: 0 };
      let view: View = {
        reportId: "rep1",
        templateFormat: "docx",
        distribution: null,
        nextRunAt: null,
        eligible: !opts.provisional,
        provisional: Boolean(opts.provisional),
        capabilities: { pdf: opts.pdf ?? true, mail: true },
      };
      server.use(
        http.get("*/api/integrations/reports/rep1/distribution", () => HttpResponse.json(view)),
        http.put("*/api/integrations/reports/rep1/distribution", async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          calls.puts.push(body);
          view = { ...view, distribution: { ...body, configuredBy: "u1", updatedAt: "2026-01-05T08:00:00Z" }, nextRunAt: "2026-01-12T06:00:00Z" };
          return HttpResponse.json(view);
        }),
        http.get("*/api/integrations/reports/rep1/deliveries", () => HttpResponse.json({ items: opts.deliveries ?? [] })),
        http.post("*/api/integrations/reports/rep1/deliveries", () => {
          calls.posts++;
          return HttpResponse.json({ id: "d1", status: "queued" }, { status: 202 });
        }),
      );
      return calls;
    }

    async function openDialog() {
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      expect(await screen.findByText("1 234")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Programmer / Diffuser" }));
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByLabelText("Envois automatiques actifs");
      return dialog;
    }

    it("saves a weekly schedule with its recipients and attachments, then sends the period now", async () => {
      mockReports();
      const calls = mockDistribution();
      const dialog = await openDialog();
      await userEvent.click(within(dialog).getByLabelText("Envois automatiques actifs"));
      await userEvent.click(within(dialog).getByLabelText("Selon un calendrier"));
      await userEvent.click(within(dialog).getByLabelText("PDF"));
      await userEvent.type(within(dialog).getByLabelText("Destinataires (une adresse par ligne)"), "A@example.org, b@example.org");
      expect(within(dialog).getByText(/2 adresses sur 50/)).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Envoyer maintenant" })).toBeDisabled();
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(calls.puts).toHaveLength(1));
      expect(calls.puts[0]).toEqual({
        enabled: true,
        schedule: { frequency: "weekly", hour: 6, minute: 0, weekday: 1, periodType: "weekly" },
        onPublish: false,
        recipients: ["a@example.org", "b@example.org"],
        recipientUserIds: [],
        allowProvisional: false,
        formats: ["docx", "pdf"],
        annexTemplateId: null,
      });
      expect(await within(dialog).findByText(/Prochain envoi programmé/)).toBeInTheDocument();
      const send = within(dialog).getByRole("button", { name: "Envoyer maintenant" });
      await waitFor(() => expect(send).toBeEnabled());
      await userEvent.click(send);
      await waitFor(() => expect(calls.posts).toBe(1));
    });

    it("refuses invalid addresses and a missing trigger before anything is saved", async () => {
      mockReports();
      const calls = mockDistribution();
      const dialog = await openDialog();
      await userEvent.click(within(dialog).getByLabelText("Envois automatiques actifs"));
      await userEvent.type(within(dialog).getByLabelText("Destinataires (une adresse par ligne)"), "pas-une-adresse");
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent("Adresses invalides : pas-une-adresse");
      expect(alert).toHaveTextContent("Choisissez un calendrier ou la publication d'un lot.");
      expect(calls.puts).toHaveLength(0);
    });

    it("hides the PDF format when no conversion service is configured and lists the sendings with their reason", async () => {
      mockReports();
      mockDistribution({
        pdf: false,
        deliveries: [
          {
            id: "d1",
            reportId: "rep1",
            trigger: "scheduled",
            period: { start: "2026-01-05", end: "2026-01-11", label: "2026-W02" },
            recipients: ["a@example.org"],
            formats: ["docx"],
            status: "blocked",
            reason: "provisional_data",
            error: null,
            attempts: 0,
            files: [],
            createdAt: "2026-01-12T06:00:00Z",
            finishedAt: "2026-01-12T06:00:05Z",
          },
        ],
      });
      const dialog = await openDialog();
      expect(within(dialog).queryByLabelText("PDF")).not.toBeInTheDocument();
      expect(within(dialog).getByText(/le service de conversion n'est pas configuré/)).toBeInTheDocument();
      expect(await within(dialog).findByText("Retenu")).toBeInTheDocument();
      expect(within(dialog).getByText("Programmé")).toBeInTheDocument();
      expect(within(dialog).getByText("Motif : les données incluent des états provisoires et la diffusion ne l'autorise pas")).toBeInTheDocument();
      expect(within(dialog).getByText(/2026-W02 · 1 destinataire/)).toBeInTheDocument();
    });
  });

  describe("scheduled distribution of provisional data", () => {
    it("asks for an explicit choice before a report with provisional data can be scheduled, then saves it", async () => {
      mockReports();
      const calls = { puts: [] as Record<string, unknown>[] };
      server.use(
        http.get("*/api/integrations/reports/rep1/distribution", () =>
          HttpResponse.json({ reportId: "rep1", templateFormat: "docx", distribution: null, nextRunAt: null, eligible: false, provisional: true, capabilities: { pdf: false, mail: true } }),
        ),
        http.put("*/api/integrations/reports/rep1/distribution", async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          calls.puts.push(body);
          return HttpResponse.json({ reportId: "rep1", templateFormat: "docx", distribution: { ...body, configuredBy: "u1", updatedAt: "2026-01-05T08:00:00Z" }, nextRunAt: null, eligible: false, provisional: true, capabilities: { pdf: false, mail: true } });
        }),
        http.get("*/api/integrations/reports/rep1/deliveries", () => HttpResponse.json({ items: [] })),
      );
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      expect(await screen.findByText("1 234")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Programmer / Diffuser" }));
      const dialog = await screen.findByRole("dialog");
      const allow = await within(dialog).findByLabelText("Autoriser la diffusion de données provisoires");
      expect(within(dialog).getByText(/Ce rapport inclut des données provisoires/)).toBeInTheDocument();
      expect(allow).toHaveAccessibleDescription(/journalisé/);
      await userEvent.click(within(dialog).getByLabelText("Envois automatiques actifs"));
      await userEvent.click(within(dialog).getByLabelText("À chaque publication d'un lot (période du lot)"));
      await userEvent.type(within(dialog).getByLabelText("Destinataires (une adresse par ligne)"), "a@example.org");
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("Autorisez explicitement la diffusion de données provisoires");
      expect(calls.puts).toHaveLength(0);
      await userEvent.click(allow);
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(calls.puts).toHaveLength(1));
      expect(calls.puts[0]).toMatchObject({ allowProvisional: true, onPublish: true, recipients: ["a@example.org"] });
    });
  });

  describe("fields available for templates", () => {
    const CATALOG = {
      locale: "fr",
      indicatorsKnown: true,
      groups: [
        { key: "indicators", items: [{ tag: "ind.arrivals", snippet: "{ind.arrivals}", label: "Arrivées : valeur" }] },
        { key: "charts", items: [{ tag: "chart.line.arrivals", snippet: "{chart.line.arrivals}", label: "Arrivées : courbe journalière" }] },
        { key: "alerts", items: [] },
      ],
    };

    it("lists the fields with a copy button each and links the sample template", async () => {
      mockReports();
      server.use(http.get("*/api/integrations/report-catalog", () => HttpResponse.json(CATALOG)));
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      await userEvent.click(await screen.findByRole("button", { name: "Champs disponibles" }));
      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByText("{chart.line.arrivals}")).toBeInTheDocument();
      expect(within(dialog).getByRole("heading", { name: "Graphiques" })).toBeInTheDocument();
      expect(within(dialog).queryByRole("heading", { name: "Alertes" })).not.toBeInTheDocument();
      expect(within(dialog).getByRole("link", { name: "Télécharger un modèle d'exemple" })).toHaveAttribute("href", expect.stringContaining("/report-catalog/sample?projectId="));
      expect(within(dialog).getByRole("link", { name: "Modèle d'exemple PowerPoint" })).toHaveAttribute("href", expect.stringContaining("format=pptx"));
      // Uploading stays an administrator task: an analyst only checks files.
      expect(within(dialog).queryByRole("heading", { name: "Déposer un modèle" })).not.toBeInTheDocument();
      // user-event provides the clipboard of the test page.
      const user = userEvent.setup();
      await user.click(within(dialog).getByRole("button", { name: "Copier ind.arrivals" }));
      expect(await within(dialog).findByText("Copié")).toBeInTheDocument();
      expect(await navigator.clipboard.readText()).toBe("{ind.arrivals}");
    });

    it("checks a template file without storing it and lists what the project cannot fill", async () => {
      mockReports();
      server.use(http.get("*/api/integrations/report-catalog", () => HttpResponse.json(CATALOG)));
      // The check posts multipart form data, which the test DOM cannot hand to the Node fetch: answer that call directly.
      const check = {
        format: "docx",
        placeholders: [
          { name: "ind.arrivals", kind: "value" },
          { name: "ind.unknown", kind: "value" },
        ],
        issues: [{ name: "ind.unknown", reason: "unknown_indicator", detail: "unknown" }],
        ok: false,
      };
      const realFetch = globalThis.fetch;
      const posted: string[] = [];
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.includes("/api/integrations/report-templates/validate")) return realFetch(input, init);
        posted.push(url);
        return Promise.resolve(new Response(JSON.stringify(check), { status: 200, headers: { "content-type": "application/json" } }));
      });
      onTestFinished(() => spy.mockRestore());
      renderWithProviders(<ReportsPage />, { user: analyst, withContext: true });
      await userEvent.click(await screen.findByRole("button", { name: "Champs disponibles" }));
      const dialog = await screen.findByRole("dialog");
      await userEvent.upload(within(dialog).getByLabelText("Fichier Word, Excel ou PowerPoint (.docx, .xlsx, .pptx)"), new File(["PK"], "modele.docx"));
      expect(await within(dialog).findByText("1 champ à corriger :")).toBeInTheDocument();
      expect(within(dialog).getByText(/indicateur absent de ce projet/)).toBeInTheDocument();
      expect(posted).toHaveLength(1);
    });

    it("lets an administrator upload a PowerPoint template and reports its version", async () => {
      mockReports();
      server.use(http.get("*/api/integrations/report-catalog", () => HttpResponse.json(CATALOG)));
      const created = { id: "tpl9", name: "Tableau de bord", format: "pptx", version: 3, active: true, placeholders: [], issues: [] };
      const realFetch = globalThis.fetch;
      const posted: { url: string; name: string | null; file: string | null }[] = [];
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.includes("/api/integrations/report-templates") || init?.method !== "POST") return realFetch(input, init);
        const form = init.body as FormData;
        posted.push({ url, name: String(form.get("name")), file: (form.get("file") as File | null)?.name ?? null });
        return new Response(JSON.stringify(created), { status: 201, headers: { "content-type": "application/json" } });
      });
      onTestFinished(() => spy.mockRestore());
      renderWithProviders(<ReportsPage />, { user: ADMIN, withContext: true });
      await userEvent.click(await screen.findByRole("button", { name: "Champs disponibles" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("heading", { name: "Déposer un modèle" })).toBeInTheDocument();
      await userEvent.type(within(dialog).getByLabelText("Nom du modèle (par défaut : nom du fichier)"), "Tableau de bord");
      await userEvent.upload(within(dialog).getByLabelText("Fichier à déposer (.docx, .xlsx, .pptx)"), new File(["PK"], "dashboard.pptx"));
      await userEvent.click(within(dialog).getByRole("button", { name: "Déposer" }));
      expect(await within(dialog).findByText(/Modèle « Tableau de bord » déposé \(version 3, PowerPoint, 0 champ à corriger\)\./)).toBeInTheDocument();
      expect(posted).toEqual([{ url: expect.stringContaining("/api/integrations/report-templates"), name: "Tableau de bord", file: "dashboard.pptx" }]);
    });
  });
});
