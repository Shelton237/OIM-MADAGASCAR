import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { FormRecord, FormUsageIndicator } from "./api";
import { formStatus, FormsPage } from "./FormsPage";
import { usageRows } from "./FormUsage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/forms",
  useSearchParams: () => new URLSearchParams(""),
}));

const version = { id: "v0000000-0000-4000-8000-000000000002", number: 2, koboVersionId: "vK2", status: "active" as const, fieldCount: 12, deployedAt: "2026-03-01T08:00:00Z", createdAt: "2026-03-01T08:00:00Z", submissionCount: 152 };
const FMR: FormRecord = {
  id: "f0000000-0000-4000-8000-000000000001",
  assetUid: "aFMRsynthetic",
  name: "FMR synthetic",
  versions: [version, { ...version, id: "v0000000-0000-4000-8000-000000000001", number: 1, status: "archived", submissionCount: 3 }],
  projectId: PROJECT.id,
  submissionCount: 155,
  attachmentsPolicy: "reference",
  normalisation: { time: { field: "date_collecte", timezone: "Indian/Antananarivo" }, place: { siteField: "site" }, subject: { kind: "group", countField: "total_personnes", attributes: {}, breakdowns: {} } } as FormRecord["normalisation"],
  currentVersionId: version.id,
  lastSubmissionAt: "2026-03-02T10:24:00Z",
  lastCatchupAt: "2026-03-02T10:30:00Z",
  consecutiveFailures: 0,
  source: "kobo",
};
const TEST_FORM: FormRecord = { ...FMR, id: "f0000000-0000-4000-8000-000000000002", assetUid: "aTest", name: "Test questionnaire", projectId: null, versions: [], currentVersionId: null, lastCatchupAt: null, submissionCount: 0, source: "xlsform", offline: true };

const ind = (code: string, name: string, fields: string[], views: Partial<FormUsageIndicator["views"]> = {}): FormUsageIndicator => ({
  id: `i-${code}`,
  code,
  name,
  kind: "count",
  formOnly: true,
  fields,
  views: { dashboards: [], map: false, sitePages: [], thresholds: 0, ...views },
});
const INDICATORS = [
  ind("observed", "Passages observés", ["_subject_count"], { dashboards: [{ id: "d1", name: "Default", isDefault: true }], map: true }),
  ind("by_transport", "Moyens de transport", ["transport"], { sitePages: ["transport"] }),
  ind("records", "Enregistrements", [], { thresholds: 2 }),
];

function mockForms() {
  server.use(
    http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [FMR, TEST_FORM] })),
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
    http.get("*/api/analytics/form-usage", () => HttpResponse.json({ indicators: INDICATORS })),
    http.get("*/api/ingestion/submissions", () => HttpResponse.json({ items: [], total: 155, forms: [{ id: FMR.id, name: FMR.name, count: 155, attention: 8, unresolvedPlaces: 3 }], summary: { total: 155, attention: 8, unresolvedPlaces: 3, lastSubmittedAt: null } })),
    http.get("*/api/ingestion/forms/:id/catalog", () => HttpResponse.json({ items: [{ path: "transport", dataTypes: ["select_one"], typeConflict: false, versions: [2], label: { fr: "Moyen de transport" }, inCurrentVersion: true }] })),
    http.get("*/api/ingestion/connector", () => HttpResponse.json({ status: "ok", baseUrl: "https://kobo.example.org", authStatus: "ok", tokenLast4: "abcd", restServiceActive: true, lastSubmissionAt: null })),
    http.get("*/api/ingestion/runs", () => HttpResponse.json({ items: [], total: 0 })),
  );
}

describe("KoBo forms", () => {
  it("derives the state of a form from stored facts only", () => {
    expect(formStatus(FMR)).toBe("synced");
    expect(formStatus({ ...FMR, lastCatchupAt: null })).toBe("pending");
    expect(formStatus({ ...FMR, consecutiveFailures: 2 })).toBe("failing");
    expect(formStatus({ ...FMR, projectId: null })).toBe("unmapped");
    expect(formStatus(TEST_FORM)).toBe("offline");
  });

  it("builds the usage rows from the field mapping and the indicator definitions, without inventing a relation", () => {
    const rows = usageRows(FMR.normalisation, INDICATORS);
    expect(rows.map((r) => r.key)).toEqual(["role:time_field", "role:place_siteField", "role:subject_countField", "field:transport", "records"]);
    // The head count question feeds the indicators that read the platform head count.
    expect(rows[2]).toMatchObject({ koboField: "total_personnes", scope: "indicators" });
    expect(rows[2]?.indicators.map((i) => i.code)).toEqual(["observed"]);
    // Date and point feed every indicator; a field without a role keeps its own indicators only.
    expect(rows[0]).toMatchObject({ koboField: "date_collecte", scope: "all", indicators: [] });
    expect(rows[3]).toMatchObject({ koboField: "transport", role: null });
    expect(rows[4]?.indicators.map((i) => i.code)).toEqual(["records"]);
    // Without a mapping and without an indicator there is nothing to show.
    expect(usageRows(undefined, [])).toEqual([]);
    // A computed field no question is mapped to is shown as computed, not as a KoBo field.
    expect(usageRows(undefined, [INDICATORS[0] as FormUsageIndicator])[0]).toMatchObject({ koboField: null, platformField: "_subject_count" });
  });

  it("lists the forms, opens the first one on its data usage and shows real relations and counts", async () => {
    mockForms();
    renderWithProviders(<FormsPage />, { user: ADMIN });
    expect(await screen.findByRole("heading", { level: 2, name: "Formulaires (2)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "FMR synthetic" })).toBeInTheDocument();
    const table = within(await screen.findByRole("table", { name: "Correspondances et utilisation" }));
    const row = (name: string) => within(table.getByRole("rowheader", { name: new RegExp(name) }).closest("tr") as HTMLElement);
    expect(row("total_personnes").getByText("Effectif (nombre de personnes)")).toBeInTheDocument();
    expect(row("total_personnes").getByText("Passages observés")).toBeInTheDocument();
    expect(row("total_personnes").getByRole("link", { name: "Tableau de bord par défaut" })).toBeInTheDocument();
    expect(row("total_personnes").getByRole("link", { name: "Carte (couche)" })).toHaveAttribute("href", "/map");
    expect(row("transport").getByText("Moyen de transport")).toBeInTheDocument();
    expect(row("transport").getByRole("link", { name: "Points de suivi" })).toBeInTheDocument();
    expect(row("Tous les enregistrements").getByRole("link", { name: "2 seuils d'alerte" })).toBeInTheDocument();
    expect(row("date_collecte").getByText("Toutes les vues du projet")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Données à examiner").closest("li")).toHaveTextContent("8"));
    expect(screen.getByText("Lieux non résolus").closest("li")).toHaveTextContent("3");

    // Versions keep the archived one; the other tabs stay one click away.
    await userEvent.click(screen.getByRole("tab", { name: "Versions" }));
    const versions = within(screen.getByRole("table", { name: "Versions du formulaire FMR synthetic" }));
    expect(versions.getByText("Archivée, données conservées")).toBeInTheDocument();
  });

  it("filters the list and says that a form without a project has no usage yet", async () => {
    mockForms();
    renderWithProviders(<FormsPage />, { user: ADMIN });
    await screen.findByRole("heading", { level: 2, name: "Formulaires (2)" });
    await userEvent.selectOptions(screen.getByLabelText("Statut"), "offline");
    expect(await screen.findByRole("heading", { level: 2, name: "Formulaires (1)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Test questionnaire" })).toBeInTheDocument();
    // Without a project the form opens on its overview; its usage tab says why there is nothing to show.
    expect(screen.getByRole("tab", { name: "Vue d'ensemble" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("tab", { name: "Utilisation des données" }));
    expect(screen.getByText(/Associez d'abord ce formulaire à un projet/)).toBeInTheDocument();
    expect(screen.getByLabelText("Projet du formulaire Test questionnaire")).toHaveValue("");
    await userEvent.type(screen.getByLabelText("Rechercher un formulaire"), "zzz");
    expect(await screen.findByText("Aucun formulaire ne correspond à la recherche ou aux filtres.")).toBeInTheDocument();
  });
});
