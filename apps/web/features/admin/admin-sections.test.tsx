import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { jobView, targetView } from "@mdp/integrations";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { AdminOverview } from "./AdminOverview";
import { ExportPage } from "./export/ExportPage";
import type { ExportJob, ExportTarget } from "./export/api";
import { GeoPage } from "./geo/GeoPage";
import { FormsPage } from "./kobo/FormsPage";
import { KoboPage } from "./kobo/KoboPage";
import { SettingsPage } from "./settings/SettingsPage";
import { ThresholdsPage } from "./thresholds/ThresholdsPage";

let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(search),
}));

const manager: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "project_manager" }] };
const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] };

beforeEach(() => {
  search = "";
  mockContext();
  server.use(http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [] })));
});

describe("KoBo connector", () => {
  const connector = {
    status: "ok",
    baseUrl: "https://kobo.example.org",
    authStatus: "ok",
    tokenSet: true,
    tokenLast4: "9f3a",
    webhookSecretSet: true,
    webhookSecretSource: "database",
    webhookSecretLast4: "k9Zq",
    webhookUrl: "https://mdp.example.org/api/ingestion/webhook",
    restServiceActive: true,
    lastSubmissionAt: "2026-03-01T10:00:00Z",
    lastCheckedAt: "2026-03-01T10:05:00Z",
    lastError: null,
    catchUpIntervalMin: 15,
    failureCount: 0,
    alertAfterFailures: 3,
    alertRecipients: ["ops@example.org"],
  };
  const runs = http.get("*/api/ingestion/runs", () =>
    HttpResponse.json({ items: [{ id: "r1", at: "2026-03-01T10:00:00Z", form: "FMP", source: "webhook", result: "failure", error: "timeout", errorCode: "network", retryCount: 2 }], total: 1 }),
  );

  it("never shows the token, only its last characters, and sends it only when typed", async () => {
    const puts: unknown[] = [];
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json(connector)),
      runs,
      http.put("*/api/ingestion/connector", async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json(connector);
      }),
    );
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Enregistré · se termine par 9f3a")).toBeInTheDocument();
    expect(screen.getByText("Connecté")).toBeInTheDocument();
    expect(screen.getByText("FMP")).toBeInTheDocument();
    expect(screen.getByText("timeout", { exact: false })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Modifier la configuration" }));
    const dialog = await screen.findByRole("dialog");
    const token = within(dialog).getByLabelText("Jeton de service");
    expect(token).toHaveValue("");
    expect(token).toHaveAttribute("type", "password");
    await userEvent.type(token, "new-secret-token");
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(puts).toEqual([{ token: "new-secret-token" }]));
  });

  it("lets a saved but never verified token be tested, then shows the stored outcome", async () => {
    let current: Record<string, unknown> = { ...connector, status: "untested", authStatus: "unconfigured", lastCheckedAt: null };
    let tests = 0;
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json(current)),
      runs,
      http.post("*/api/ingestion/connector/test", () => {
        tests++;
        current = { ...connector, status: "unauthorized", authStatus: "unauthorized", lastError: "KoBo rejected the token" };
        return HttpResponse.json({ ok: false, status: "unauthorized", code: "unauthorized", message: "KoBo rejected the token" });
      }),
    );
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("À tester")).toBeInTheDocument();
    const test = screen.getByRole("button", { name: "Tester la connexion" });
    expect(test).toBeEnabled();
    await userEvent.click(test);
    await waitFor(() => expect(tests).toBe(1));
    expect(await screen.findByText("Jeton refusé par KoBo")).toBeInTheDocument();
    expect(await screen.findByText("Jeton refusé")).toBeInTheDocument();
    expect(screen.getByText("Dernière erreur : KoBo rejected the token")).toBeInTheDocument();
  });

  it("keeps Test disabled while no URL or token is saved", async () => {
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json({ ...connector, status: "not_configured", baseUrl: null, authStatus: "unconfigured", tokenSet: false, tokenLast4: null })),
      runs,
    );
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Non configuré")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tester la connexion" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Configurer le connecteur" })).toBeInTheDocument();
  });

  it("rotates the webhook secret after confirmation and shows it once with the KoBo REST Service settings", async () => {
    let rotations = 0;
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json(connector)),
      runs,
      http.post("*/api/ingestion/connector/webhook-secret", () => {
        rotations++;
        return HttpResponse.json({ secret: "s3cr3t-value-shown-once", last4: "once" }, { status: 201 });
      }),
    );
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Généré dans la console · se termine par k9Zq")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Renouveler le secret" }));
    const confirm = await screen.findByRole("dialog");
    expect(rotations).toBe(0);
    await userEvent.click(within(confirm).getByRole("button", { name: "Renouveler" }));
    const shown = await screen.findByTestId("webhook-secret");
    expect(shown).toHaveTextContent("s3cr3t-value-shown-once");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("https://mdp.example.org/api/ingestion/webhook?asset=UID_DU_FORMULAIRE")).toBeInTheDocument();
    expect(within(dialog).getByText("x-mdp-webhook-secret")).toBeInTheDocument();
    expect(within(dialog).getByText("JSON")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "J'ai copié le secret" }));
    await waitFor(() => expect(screen.queryByTestId("webhook-secret")).not.toBeInTheDocument());
    expect(rotations).toBe(1);
  });

  it("shows an access error to a caller without the right", async () => {
    renderWithProviders(<KoboPage />, { user: analyst });
    expect(await screen.findByText(/pas le droit/)).toBeInTheDocument();
  });
});

describe("Forms", () => {
  const form = {
    id: "f1",
    assetUid: "aXyz",
    name: "Flow monitoring v3",
    koboStatus: "deployed",
    versions: [
      { id: "v3", number: 3, koboVersionId: "vK3", status: "active", fieldCount: 12, deployedAt: null, createdAt: "2026-03-01T00:00:00Z", submissionCount: 40 },
      { id: "v1", number: 1, koboVersionId: "vK1", status: "archived", fieldCount: 10, deployedAt: null, createdAt: "2026-01-01T00:00:00Z", submissionCount: 2 },
    ],
    projectId: null as string | null,
    submissionCount: 42,
    attachmentsPolicy: "reference",
    normalisation: { time: { timezone: "Indian/Antananarivo" }, place: { regionField: "lieu/region" }, subject: { kind: "individual", attributes: { sex: "sexe" } } },
    currentVersionId: "v3",
    lastSubmissionAt: null,
    lastCatchupAt: null,
    consecutiveFailures: 0,
    lastError: null,
  };
  const catalog = {
    items: [
      { path: "lieu", dataTypes: ["group"], typeConflict: false, versions: [1, 3], label: { fr: "Lieu" }, inCurrentVersion: true },
      { path: "lieu/region", dataTypes: ["select_one"], typeConflict: false, versions: [1, 3], label: { fr: "Région", en: "Region" }, inCurrentVersion: true },
      { path: "lieu/district", dataTypes: ["select_one"], typeConflict: false, versions: [3], label: { fr: "District", en: "District" }, inCurrentVersion: true },
      { path: "date_arrivee", dataTypes: ["date"], typeConflict: false, versions: [1, 3], label: { fr: "Date d'arrivée", en: "Arrival date" }, inCurrentVersion: true },
      { path: "nom", dataTypes: ["text"], typeConflict: false, versions: [1, 3], label: { fr: "Nom du répondant", en: "Respondent name" }, inCurrentVersion: true },
      { path: "telephone", dataTypes: ["text"], typeConflict: false, versions: [1], label: { fr: "Téléphone", en: "Phone" }, inCurrentVersion: false },
      { path: "sexe", dataTypes: ["select_one"], typeConflict: false, versions: [1, 3], label: { fr: "Sexe", en: "Sex" }, inCurrentVersion: true },
    ],
  };

  it("maps a form to a project the user can map, and offers attachment copy only as coming soon", async () => {
    const patches: unknown[] = [];
    server.use(
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [form] })),
      http.patch("*/api/ingestion/forms/f1", async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json(form);
      }),
    );
    renderWithProviders(<FormsPage />, { user: manager });
    // A form without a project opens on its overview; its archived version stays listed in the Versions tab.
    expect(await screen.findByRole("heading", { level: 2, name: "Flow monitoring v3" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Copier dans la plateforme (bientôt disponible)" })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(within(screen.getByRole("rowheader", { name: "v1" }).closest("tr") as HTMLElement).getByText("Archivée, données conservées")).toBeInTheDocument();
    await userEvent.selectOptions(await screen.findByLabelText("Projet du formulaire Flow monitoring v3"), PROJECT.id);
    await waitFor(() => expect(patches).toEqual([{ projectId: PROJECT.id }]));
  });

  it("runs the per-form actions, confirming the heavy ones", async () => {
    const calls: string[] = [];
    server.use(
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [{ ...form, projectId: PROJECT.id }] })),
      http.get("*/api/ingestion/forms/f1/catalog", () => HttpResponse.json(catalog)),
      http.post("*/api/ingestion/forms/f1/sync-schema", () => {
        calls.push("sync");
        return HttpResponse.json({ versionId: "v4", versionNumber: 4, koboVersionId: "vK4", created: true, changes: null });
      }),
      http.post("*/api/ingestion/forms/f1/reprocess", () => {
        calls.push("reprocess");
        return HttpResponse.json({ queued: true, jobId: "j1" }, { status: 202 });
      }),
      http.post("*/api/ingestion/forms/f1/catchup", async ({ request }) => {
        calls.push(`catchup:${((await request.json()) as { mode: string }).mode}`);
        return HttpResponse.json({ queued: true, jobId: "j2" }, { status: 202 });
      }),
    );
    renderWithProviders(<FormsPage />, { user: manager });
    await userEvent.click(await screen.findByRole("tab", { name: "Vue d'ensemble" }));
    expect(await screen.findByText("http://localhost:3000/api/ingestion/webhook?asset=aXyz")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Synchroniser le schéma" }));
    await waitFor(() => expect(calls).toEqual(["sync"]));

    await userEvent.click(screen.getByRole("button", { name: "Retraiter" }));
    let dialog = await screen.findByRole("dialog");
    expect(calls).toEqual(["sync"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Retraiter" }));
    await waitFor(() => expect(calls).toEqual(["sync", "reprocess"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Rattrapage complet" }));
    dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Lancer le rattrapage" }));
    await waitFor(() => expect(calls).toEqual(["sync", "reprocess", "catchup:full"]));
  });

  it("edits the field mapping with labels in the interface language and excluded personal fields", async () => {
    const patches: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [{ ...form, projectId: PROJECT.id }] })),
      http.get("*/api/ingestion/forms/f1/catalog", () => HttpResponse.json(catalog)),
      http.patch("*/api/ingestion/forms/f1", async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(form);
      }),
    );
    renderWithProviders(<FormsPage />, { user: manager });
    await userEvent.click(await screen.findByRole("tab", { name: "Correspondance des champs" }));
    const region = await screen.findByLabelText("Région");
    expect(region).toHaveValue("lieu/region");
    await userEvent.selectOptions(screen.getByLabelText("Date de l'événement"), "date_arrivee");
    expect(screen.getByRole("option", { name: "Date d'arrivée · date_arrivee" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Rechercher une question"), "zzz");
    expect(screen.getByText("Aucune question ne correspond à la recherche.")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Rechercher une question"));
    await userEvent.type(screen.getByLabelText("Rechercher une question"), "nom");
    await userEvent.click(screen.getByLabelText("Nom du répondant · nom"));
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer la correspondance" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      normalisation: {
        time: { timezone: "Indian/Antananarivo", field: "date_arrivee" },
        place: { regionField: "lieu/region" },
        // `breakdowns` (ADR-0023) comes from the shared schema default: the console sends it back untouched.
        subject: { kind: "individual", attributes: { sex: "sexe" }, breakdowns: {} },
        excludeFields: ["nom"],
        // Data-quality settings of the form (none in this fixture), sent with the mapping.
        duplicateKey: [],
        rules: [],
      },
    });
  });

  it("shows the API validation errors next to the field concerned", async () => {
    server.use(
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [{ ...form, projectId: PROJECT.id }] })),
      http.get("*/api/ingestion/forms/f1/catalog", () => HttpResponse.json(catalog)),
      http.patch("*/api/ingestion/forms/f1", () =>
        HttpResponse.json(
          { error: { code: "validation_failed", message: "Invalid input", details: [{ path: ["normalisation", "time", "timezone"], message: "Too big" }] } },
          { status: 422 },
        ),
      ),
    );
    renderWithProviders(<FormsPage />, { user: manager });
    await userEvent.click(await screen.findByRole("tab", { name: "Correspondance des champs" }));
    await screen.findByLabelText("Région");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer la correspondance" }));
    expect(await screen.findByText("Valeur refusée : Too big")).toBeInTheDocument();
    expect(screen.getByLabelText("Fuseau horaire")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("Geography", () => {
  it("resolves an unresolved location through a unit and keeps the alias option", async () => {
    const posts: unknown[] = [];
    server.use(
      http.get("*/api/ingestion/quarantine", () =>
        HttpResponse.json({ items: [{ id: "q1", label: "Ambovombe Androy", occurrences: 63, status: "open", suggestions: [{ unitId: "u1", name: "Ambovombe" }] }], total: 1 }),
      ),
      http.get("*/api/ingestion/units/search", () => HttpResponse.json({ items: [] })),
      http.post("*/api/ingestion/quarantine/q1/resolve", async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ reintegrated: 63 });
      }),
    );
    renderWithProviders(<GeoPage />, { user: ADMIN });
    const input = await screen.findByLabelText("Unité pour le libellé Ambovombe Androy");
    const save = screen.getByRole("button", { name: "Enregistrer la correspondance de Ambovombe Androy" });
    expect(save).toBeDisabled();
    await userEvent.type(input, "Ambovombe");
    await userEvent.click(save);
    await waitFor(() => expect(posts).toEqual([{ unitId: "u1", createAlias: true }]));
  });

  it("states that everything is resolved when the quarantine is empty", async () => {
    server.use(http.get("*/api/ingestion/quarantine", () => HttpResponse.json({ items: [], total: 0 })));
    renderWithProviders(<GeoPage />, { user: ADMIN });
    expect(await screen.findByText("Tous les lieux sont résolus.")).toBeInTheDocument();
  });
});

describe("Thresholds and alerts", () => {
  const threshold = {
    id: "t1",
    projectId: PROJECT.id,
    name: "Hausse arrivées",
    indicatorId: "i1",
    indicatorCode: "arrivals",
    rule: { type: "relative", percent: 50, days: 7, minCurrent: 1, zeroBaselineValue: null },
    targetLevel: "district",
    targetIds: null,
    overrides: [],
    severity: "warning",
    minRepeatMinutes: 1440,
    recipients: [{ channel: "email", address: "ops@example.org" }],
    states: ["provisional"],
    enabled: true,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  it("creates a relative threshold with the schema of the analytics contract", async () => {
    const posts: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/analytics/thresholds", () => HttpResponse.json({ items: [threshold] })),
      http.get("*/api/analytics/indicators", () => HttpResponse.json({ items: [{ id: "i1", code: "arrivals", name: "Arrivées" }] })),
      http.post("*/api/analytics/thresholds", async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(threshold, { status: 201 });
      }),
    );
    renderWithProviders(<ThresholdsPage />, { user: manager, withContext: true });
    expect(await screen.findByText("Hausse arrivées")).toBeInTheDocument();
    expect(screen.getByText(/hausse de plus de 50 % sur 7 jours/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Ajouter un seuil" })[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    expect(within(dialog).getByText("Saisissez un nom.")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText("Nom du seuil"), "Nouveau seuil");
    await userEvent.selectOptions(await within(dialog).findByLabelText("Indicateur"), "i1");
    await userEvent.type(within(dialog).getByLabelText("Hausse (%)"), "30");
    await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ projectId: PROJECT.id, name: "Nouveau seuil", indicatorId: "i1", rule: { type: "relative", percent: 30, days: 7 }, targetLevel: "district" });
  });

  it("hides write controls from a user without the right", async () => {
    server.use(http.get("*/api/analytics/thresholds", () => HttpResponse.json({ items: [threshold] })));
    renderWithProviders(<ThresholdsPage />, { user: analyst, withContext: true });
    expect(await screen.findByText("Hausse arrivées")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter un seuil" })).not.toBeInTheDocument();
  });

  it("acknowledges an open alert from the history", async () => {
    search = "tab=alerts";
    const acks: string[] = [];
    server.use(
      http.get("*/api/analytics/alerts", () =>
        HttpResponse.json({
          items: [{ id: "a1", projectId: PROJECT.id, thresholdId: "t1", thresholdName: "Hausse arrivées", targetName: "Toliara", severity: "warning", status: "open", changePct: 62.4, raisedAt: "2026-03-01T10:00:00Z", acknowledgedAt: null, acknowledgedBy: null }],
          total: 1,
        }),
      ),
      http.post("*/api/analytics/alerts/a1/acknowledge", () => {
        acks.push("a1");
        return HttpResponse.json({});
      }),
    );
    renderWithProviders(<ThresholdsPage />, { user: manager, withContext: true });
    await userEvent.click(await screen.findByRole("button", { name: "Prendre en compte l'alerte : Hausse arrivées - Toliara" }));
    await waitFor(() => expect(acks).toEqual(["a1"]));
  });
});

/** API views as they travel in JSON (dates become strings). */
type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;
type ApiTarget = Json<ReturnType<typeof targetView>>;
type ApiJob = Json<ReturnType<typeof jobView>>;

describe("Export", () => {
  // Fixtures typed with the server views: a renamed or invented field fails the typecheck.
  const target: ApiTarget = {
    id: "x1",
    name: "DHIS2 national",
    kind: "dhis2",
    projectId: null,
    config: { baseUrl: "https://dhis2.example.org" },
    secretSet: true,
    secretHint: "7f3a",
    exportableStates: ["validated", "published"],
    trigger: "manual",
    schedule: null,
    nextRunAt: null,
    enabled: true,
    liveEnabled: false,
    mappingCount: 0,
    createdAt: "2026-03-01T09:00:00.000Z",
    updatedAt: "2026-03-01T09:00:00.000Z",
  };
  const job = (id: string, label: string, over: Partial<ApiJob>): ApiJob => ({
    id,
    targetId: "x1",
    projectId: PROJECT.id,
    trigger: "manual",
    mode: "live",
    scope: { period: { start: "2026-03-02", end: "2026-03-08", label, type: "custom" }, unitCodes: null, states: ["validated", "published"], force: false },
    status: "succeeded",
    retryOf: null,
    payloadSha256: "ab".repeat(32),
    rowCount: 12,
    excludedCount: 0,
    summary: null,
    hasArtifact: false,
    artifactName: null,
    attempts: 1,
    maxAttempts: 5,
    nextAttemptAt: "2026-03-01T10:00:00.000Z",
    error: null,
    requestedBy: null,
    createdAt: "2026-03-01T10:00:00.000Z",
    startedAt: "2026-03-01T10:00:01.000Z",
    finishedAt: "2026-03-01T10:00:02.000Z",
    ...over,
  });
  const jobs: ApiJob[] = [
    job("j1", "S10", { mode: "dry_run", status: "dry_run", summary: { dryRun: true, points: 12, excluded: {} } }),
    job("j2", "S09", {
      summary: { httpStatus: 200, status: "SUCCESS", counts: { imported: 10, updated: 2, ignored: 0, deleted: 0 }, conflicts: [], message: "", expected: 12, sent: 12, skippedUnchanged: 0, excluded: {} },
    }),
    job("j3", "S08", {
      status: "partial",
      error: "1 conflict(s) reported by DHIS2",
      summary: { httpStatus: 200, status: "WARNING", counts: { imported: 11, updated: 0, ignored: 0, deleted: 0 }, conflicts: [{ object: "OU1", value: "invalid" }], message: "", expected: 12, sent: 12 },
    }),
  ];

  it("reads only fields that the API views provide", () => {
    const targetFields: [Exclude<keyof ExportTarget, keyof ApiTarget>] extends [never] ? true : false = true;
    const jobFields: [Exclude<keyof ExportJob, keyof ApiJob>] extends [never] ? true : false = true;
    expect([targetFields, jobFields]).toEqual([true, true]);
  });

  it("shows the secret hint, never a secret, and says when a short secret has no hint", async () => {
    server.use(
      http.get("*/api/integrations/export-targets", () =>
        HttpResponse.json({ items: [target, { ...target, id: "x2", name: "DHIS2 test", secretHint: null }, { ...target, id: "x3", name: "Fichier", kind: "flatfile", secretSet: false, secretHint: null }] }),
      ),
      http.get("*/api/integrations/export-targets/:id/mappings", () => HttpResponse.json({ mappings: [] })),
      http.get("*/api/integrations/export-jobs", () => HttpResponse.json({ items: [] })),
    );
    renderWithProviders(<ExportPage />, { user: ADMIN, withContext: true });
    const first = await screen.findByRole("region", { name: "DHIS2 national" });
    expect(within(first).getByText("Enregistrés · se terminent par 7f3a")).toBeInTheDocument();
    expect(within(first).queryByText("Aucun identifiant enregistré")).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "DHIS2 test" })).getByText("Enregistrés · secret court, aucun indice affiché")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Fichier" })).getByText("Aucun identifiant enregistré")).toBeInTheDocument();
  });

  it("allows a dry run, keeps the live transfer disabled with the reason, and shows jobs with period and import summary", async () => {
    const posts: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/integrations/export-targets", () => HttpResponse.json({ items: [target] })),
      http.get("*/api/integrations/export-targets/x1/mappings", () => HttpResponse.json({ mappings: [] })),
      http.get("*/api/integrations/export-jobs", () => HttpResponse.json({ items: jobs })),
      http.post("*/api/integrations/export-jobs", async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...jobs[0], id: "j4", duplicateOf: null }, { status: 202 });
      }),
    );
    renderWithProviders(<ExportPage />, { user: ADMIN, withContext: true });
    expect(await screen.findByText("DHIS2 national")).toBeInTheDocument();
    expect(screen.getByText("Instance de test en attente")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Envoyer maintenant" })).toBeDisabled();

    const table = await screen.findByRole("table", { name: "Envois" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    const dryRow = rows[0] as HTMLElement;
    const liveRow = rows[1] as HTMLElement;
    const partialRow = rows[2] as HTMLElement;
    expect(within(dryRow).getByText("S10")).toBeInTheDocument();
    expect(within(dryRow).getByText("12 lignes")).toBeInTheDocument();
    expect(within(dryRow).getByText("12 valeurs préparées, rien n'est envoyé")).toBeInTheDocument();
    expect(within(dryRow).getByRole("link", { name: "Télécharger la charge JSON de l'essai à blanc de la période S10" })).toBeInTheDocument();
    expect(within(liveRow).getByText("S09")).toBeInTheDocument();
    expect(within(liveRow).getByText("Importés : 10 · mis à jour : 2 · ignorés : 0 · supprimés : 0")).toBeInTheDocument();
    expect(within(partialRow).getByText("Importés : 11 · mis à jour : 0 · ignorés : 0 · supprimés : 0 · 1 conflit signalé par DHIS2")).toBeInTheDocument();
    expect(within(partialRow).getByText("1 conflict(s) reported by DHIS2")).toBeInTheDocument();
    expect(within(partialRow).getByRole("button", { name: "Réessayer l'envoi de la période S08" })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Période"), "S11");
    await userEvent.type(screen.getByLabelText("Début"), "2026-03-09");
    await userEvent.type(screen.getByLabelText("Fin"), "2026-03-15");
    await userEvent.click(screen.getByRole("button", { name: "Essai à blanc" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ targetId: "x1", projectId: PROJECT.id, mode: "dry_run", period: { label: "S11" } });
  });
});

describe("Settings", () => {
  const policy = {
    passwordMinLength: 12,
    passwordRequireUpper: true,
    passwordRequireLower: true,
    passwordRequireDigit: true,
    passwordRequireSymbol: true,
    passwordMaxAgeDays: 0,
    lockoutThreshold: 5,
    lockoutMinutes: 15,
    sessionIdleMinutes: 30,
    sessionAbsoluteHours: 12,
    mfaRequired: false,
  };

  it("saves only the changed policy fields and the disclaimer text per language", async () => {
    const puts: unknown[] = [];
    const disclaimers: unknown[] = [];
    server.use(
      http.get("*/api/core/settings/auth", () => HttpResponse.json(policy)),
      http.put("*/api/core/settings/auth", async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json(policy);
      }),
      http.put("*/api/core/settings/disclaimer", async ({ request }) => {
        disclaimers.push(await request.json());
        return HttpResponse.json({ text: {} });
      }),
    );
    renderWithProviders(<SettingsPage />, { user: ADMIN });
    const idle = await screen.findByLabelText("Expiration de session par inactivité (minutes)");
    await userEvent.clear(idle);
    await userEvent.type(idle, "20");
    const forms = screen.getAllByRole("form", { hidden: false });
    await userEvent.click(within(forms[1] as HTMLElement).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(puts).toEqual([{ sessionIdleMinutes: 20 }]));
    await userEvent.type(screen.getByLabelText("Texte en français"), "Données provisoires");
    await userEvent.click(within(forms[0] as HTMLElement).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(disclaimers).toEqual([{ text: { fr: "Données provisoires", en: "" } }]));
  });

  it("refuses an out-of-range value", async () => {
    server.use(http.get("*/api/core/settings/auth", () => HttpResponse.json(policy)), http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })));
    renderWithProviders(<SettingsPage />, { user: ADMIN });
    const length = await screen.findByLabelText("Longueur minimale du mot de passe");
    await userEvent.clear(length);
    await userEvent.type(length, "3");
    expect(await screen.findByText("Valeur entre 8 et 128.")).toBeInTheDocument();
  });
});

describe("Administration overview", () => {
  it("shows a not configured connector as a neutral state, not as an error, and only the cards the user may see", async () => {
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json({ status: "not_configured", baseUrl: null, authStatus: "unconfigured", tokenLast4: null, restServiceActive: false, lastSubmissionAt: null, lastCheckedAt: null, lastError: null, catchUpIntervalMin: 15, failureCount: 0, alertAfterFailures: 3, alertRecipients: [] })),
      http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [] })),
      http.get("*/api/integrations/export-targets", () => HttpResponse.json({ items: [] })),
      http.get("*/api/ingestion/quarantine", () => HttpResponse.json({ items: [{ id: "q1", label: "Majunga", occurrences: 96, status: "open", suggestions: [] }], total: 1 })),
      http.get("*/api/analytics/thresholds", () => HttpResponse.json({ items: [] })),
      http.get("*/api/core/users", () => HttpResponse.json({ items: [], total: 0 })),
      http.get("*/api/core/projects", () => HttpResponse.json({ items: [] })),
      http.get("*/api/core/audit", () => HttpResponse.json({ items: [] })),
    );
    renderWithProviders(<AdminOverview />, { user: ADMIN, withContext: true });
    expect(await screen.findByText("Non configuré")).toBeInTheDocument();
    expect(await screen.findByText("1 à résoudre")).toBeInTheDocument();
    // Once as a card of the hub, once as a card of the platform status.
    expect(screen.getAllByText("Journal d'audit").length).toBeGreaterThan(0);
  });

  it("treats the former error answer of an unconfigured connector as not configured", async () => {
    server.use(http.get("*/api/ingestion/connector", () => HttpResponse.json({ error: { code: "not_configured", message: "x" } }, { status: 404 })));
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Non configuré")).toBeInTheDocument();
  });
});
