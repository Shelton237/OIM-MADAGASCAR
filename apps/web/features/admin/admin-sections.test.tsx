import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { AdminOverview } from "./AdminOverview";
import { ExportPage } from "./export/ExportPage";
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
    baseUrl: "https://kobo.example.org",
    authStatus: "connected",
    tokenLast4: "9f3a",
    restServiceActive: true,
    lastSubmissionAt: "2026-03-01T10:00:00Z",
    lastSuccessAt: "2026-03-01T10:05:00Z",
    lastError: null,
    catchUpIntervalMin: 15,
    failureCount: 0,
    alertAfterFailures: 3,
    alertRecipients: ["ops@example.org"],
  };

  it("never shows the token, only its last characters, and sends it only when typed", async () => {
    const puts: unknown[] = [];
    server.use(
      http.get("*/api/ingestion/connector", () => HttpResponse.json(connector)),
      http.get("*/api/ingestion/runs", () => HttpResponse.json({ items: [{ id: "r1", at: "2026-03-01T10:00:00Z", formName: "FMP", source: "webhook", result: "failure", error: "timeout", retryCount: 2 }], total: 1 })),
      http.put("*/api/ingestion/connector", async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json(connector);
      }),
    );
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Enregistré · se termine par 9f3a")).toBeInTheDocument();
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

  it("shows an access error to a caller without the right", async () => {
    renderWithProviders(<KoboPage />, { user: analyst });
    expect(await screen.findByText(/pas le droit/)).toBeInTheDocument();
  });
});

describe("Forms", () => {
  it("maps a form to a project the user can map", async () => {
    const patches: unknown[] = [];
    server.use(
      http.get("*/api/ingestion/forms", () =>
        HttpResponse.json({
          items: [{ id: "f1", assetUid: "aXyz", name: "Flow monitoring v3", versions: [{ number: 3, at: null, state: "active" }, { number: 1, at: null, state: "archived" }], projectId: null, submissionCount: 42, attachmentsPolicy: "reference" }],
        }),
      ),
      http.patch("*/api/ingestion/forms/f1", async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json({});
      }),
    );
    renderWithProviders(<FormsPage />, { user: manager });
    expect(await screen.findByText("Flow monitoring v3")).toBeInTheDocument();
    expect(screen.getByText(/v1 archivées, données conservées/)).toBeInTheDocument();
    await userEvent.selectOptions(await screen.findByLabelText("Projet du formulaire Flow monitoring v3"), PROJECT.id);
    await waitFor(() => expect(patches).toEqual([{ projectId: PROJECT.id }]));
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

describe("Export", () => {
  const target = { id: "x1", name: "DHIS2 national", kind: "dhis2", projectId: null, config: {}, secretLast4: null, exportableStates: ["validated", "published"], trigger: "manual", enabled: true, liveEnabled: false };

  it("allows a dry run, keeps the live transfer disabled with the reason, and shows jobs", async () => {
    const jobs: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/integrations/export-targets", () => HttpResponse.json({ items: [target] })),
      http.get("*/api/integrations/export-targets/x1/mappings", () => HttpResponse.json({ mappings: [] })),
      http.get("*/api/integrations/export-jobs", () => HttpResponse.json({ items: [{ id: "j1", targetId: "x1", mode: "dry_run", status: "dry_run", periodLabel: "S10", createdAt: "2026-03-01T10:00:00Z", rowCount: 12, importSummary: null, error: null }] })),
      http.post("*/api/integrations/export-jobs", async ({ request }) => {
        jobs.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: "j2" }, { status: 201 });
      }),
    );
    renderWithProviders(<ExportPage />, { user: ADMIN, withContext: true });
    expect(await screen.findByText("DHIS2 national")).toBeInTheDocument();
    expect(screen.getByText("Instance de test en attente")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Envoyer maintenant" })).toBeDisabled();
    expect(await screen.findByText("12 lignes")).toBeInTheDocument();
    await screen.findByLabelText("Période");
    await userEvent.type(screen.getByLabelText("Période"), "S11");
    await userEvent.type(screen.getByLabelText("Début"), "2026-03-09");
    await userEvent.type(screen.getByLabelText("Fin"), "2026-03-15");
    await userEvent.click(screen.getByRole("button", { name: "Essai à blanc" }));
    await waitFor(() => expect(jobs).toHaveLength(1));
    expect(jobs[0]).toMatchObject({ targetId: "x1", projectId: PROJECT.id, mode: "dry_run", period: { label: "S11" } });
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
      http.get("*/api/ingestion/connector", () => HttpResponse.json({ status: "not_configured", baseUrl: null, authStatus: "unconfigured", tokenLast4: null, restServiceActive: false, lastSubmissionAt: null, lastSuccessAt: null, lastError: null, catchUpIntervalMin: 15, failureCount: 0, alertAfterFailures: 3, alertRecipients: [] })),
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
    expect(screen.getByText("Journal d'audit")).toBeInTheDocument();
  });

  it("treats the former error answer of an unconfigured connector as not configured", async () => {
    server.use(http.get("*/api/ingestion/connector", () => HttpResponse.json({ error: { code: "not_configured", message: "x" } }, { status: 404 })));
    renderWithProviders(<KoboPage />, { user: ADMIN });
    expect(await screen.findByText("Non configuré")).toBeInTheDocument();
  });
});
