import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/features/shell/lib/api";
import { mockContext } from "@/test-utils/fixtures";
import { ADMIN, renderWithProviders } from "@/test-utils/render";
import { KoboPage } from "../kobo/KoboPage";
import { server } from "@/test-utils/server";
import { originOfUrl, outboundErrorMessage } from "./outbound";
import { parseSubmissionRef } from "./retention-api";
import { RetentionSettings } from "./RetentionSettings";

const DEFAULTS = { supersededPayloadDays: 180, rawPayloadMonths: null, aiLogDays: 365, notificationDays: 90 };
const P1 = "11111111-1111-4111-8111-111111111111";
const UUID = "22222222-2222-4222-8222-222222222222";

function mockRetention() {
  const seen: { puts: Record<string, unknown>[]; erases: Record<string, unknown>[] } = { puts: [], erases: [] };
  let erased = false;
  server.use(
    http.get("*/api/core/retention", () => HttpResponse.json({ defaults: DEFAULTS, items: [{ projectId: P1, projectName: "Synthetic project", policy: DEFAULTS, isDefault: true, updatedAt: null }] })),
    http.put("*/api/core/retention", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.puts.push(body);
      const { projectId: _p, ...policy } = body;
      return HttpResponse.json({ projectId: P1, projectName: "Synthetic project", policy: { ...DEFAULTS, ...policy }, isDefault: false, updatedAt: "2026-10-14T10:00:00Z" });
    }),
    http.get("*/api/core/retention/submissions", () =>
      HttpResponse.json({
        items: [
          { id: "s1", koboUuid: UUID, koboId: 12, rootUuid: null, formId: "f1", formName: "FMP form", projectId: P1, submittedAt: "2026-03-01T08:00:00Z", live: true, payloadPurgedAt: erased ? "2026-10-14T10:00:00Z" : null, payloadPurgeKind: erased ? "erased" : null },
        ],
      }),
    ),
    http.post("*/api/core/retention/submissions", async ({ request }) => {
      seen.erases.push((await request.json()) as Record<string, unknown>);
      erased = true;
      return HttpResponse.json({ erased: 1, submissions: [] });
    }),
  );
  return seen;
}

beforeEach(() => {
  mockContext();
});

describe("outbound URL messages", () => {
  it("explains a secret bound to another origin and a refused URL, and nothing else", () => {
    const t = (k: string) => k;
    expect(outboundErrorMessage(t, new ApiError(422, "credentials_required", "x"), "token")).toBe("tokenRequired");
    expect(outboundErrorMessage(t, new ApiError(422, "credentials_required", "x"))).toBe("secretRequired");
    expect(outboundErrorMessage(t, new ApiError(422, "outbound_refused", "x"))).toBe("refused");
    expect(outboundErrorMessage(t, new ApiError(422, "validation_failed", "x"))).toBeNull();
    expect(originOfUrl("https://kobo.example.org/api")).toBe("https://kobo.example.org");
    expect(originOfUrl("not a url")).toBeNull();
  });

  it("reads a KoBo _uuid or _id", () => {
    expect(parseSubmissionRef(` ${UUID.toUpperCase()} `)).toEqual({ koboUuid: UUID });
    expect(parseSubmissionRef("12345")).toEqual({ koboId: 12345 });
    expect(parseSubmissionRef("0")).toBeNull();
    expect(parseSubmissionRef("Jean")).toBeNull();
  });
});

describe("retention settings", () => {
  it("saves a shorter delay and asks for confirmation before minimising old answers", async () => {
    const seen = mockRetention();
    const user = userEvent.setup();
    renderWithProviders(<RetentionSettings />, { user: ADMIN });
    // No policy saved yet: the screen says the defaults apply until the data controller decides (ADR-0027).
    expect(await screen.findByText(/à valider par le responsable des données/)).toBeTruthy();
    const field = await screen.findByRole("spinbutton", { name: /remplacées ou supprimées/i });
    await user.clear(field);
    await user.type(field, "30");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(seen.puts).toHaveLength(1));
    expect(seen.puts[0]).toMatchObject({ projectId: P1, supersededPayloadDays: 30, rawPayloadMonths: null });

    await user.click(screen.getByRole("checkbox", { name: /minimiser/i }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/24 mois/)).toBeTruthy();
    expect(seen.puts).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(seen.puts).toHaveLength(2));
    expect(seen.puts[1]).toMatchObject({ rawPayloadMonths: 24 });
  });

  it("finds a submission by its KoBo id and erases it after confirmation, with a reason", async () => {
    const seen = mockRetention();
    const user = userEvent.setup();
    renderWithProviders(<RetentionSettings />, { user: ADMIN });
    const ref = await screen.findByRole("textbox", { name: /identifiant kobo/i });
    await user.type(ref, "Jean");
    expect(screen.getByRole("button", { name: "Rechercher" })).toHaveProperty("disabled", true);
    await user.clear(ref);
    await user.type(ref, UUID);
    await user.click(screen.getByRole("button", { name: "Rechercher" }));
    const table = await screen.findByRole("table", { name: /révisions enregistrées/i });
    expect(within(table).getByText("FMP form")).toBeTruthy();
    expect(within(table).getByText("Conservé")).toBeTruthy();
    const erase = screen.getByRole("button", { name: "Effacer le contenu" });
    expect(erase).toHaveProperty("disabled", true);
    await user.type(screen.getByRole("textbox", { name: /motif/i }), "Demande REF-001");
    await user.click(erase);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Effacer le contenu" }));
    await waitFor(() => expect(seen.erases).toEqual([{ koboUuid: UUID, reason: "Demande REF-001" }]));
    expect(await within(await screen.findByRole("table")).findByText("Effacé")).toBeTruthy();
  });
});

describe("KoBo server URL and token binding", () => {
  const connector = {
    status: "ok", baseUrl: "https://kobo.example.org", authStatus: "ok", tokenSet: true, tokenLast4: "9f3a", webhookSecretSet: true, webhookSecretSource: "database",
    webhookSecretLast4: "k9Zq", webhookUrl: "https://mdp.example.org/api/ingestion/webhook", restServiceActive: true, lastSubmissionAt: null, lastCheckedAt: null,
    lastError: null, catchUpIntervalMin: 15, failureCount: 0, alertAfterFailures: 3, alertRecipients: [],
  };

  it("asks for the token again when the server origin changes, and explains a refused URL", async () => {
    const puts: unknown[] = [];
    server.use(
      http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [] })),
      http.get("*/api/ingestion/connector", () => HttpResponse.json(connector)),
      http.get("*/api/ingestion/runs", () => HttpResponse.json({ items: [], total: 0 })),
      http.put("*/api/ingestion/connector", async ({ request }) => {
        const body = (await request.json()) as { baseUrl?: string };
        puts.push(body);
        if (body.baseUrl?.includes("169.254")) return HttpResponse.json({ error: { code: "outbound_refused", message: "refused" } }, { status: 422 });
        return HttpResponse.json(connector);
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<KoboPage />, { user: ADMIN });
    await user.click(await screen.findByRole("button", { name: "Modifier la configuration" }));
    const dialog = await screen.findByRole("dialog");
    const url = within(dialog).getByRole("textbox", { name: /serveur/i });
    const save = within(dialog).getByRole("button", { name: "Enregistrer" });
    // Same origin, another path: the saved token still applies.
    await user.clear(url);
    await user.type(url, "https://kobo.example.org/kf");
    expect(save).toHaveProperty("disabled", false);
    // Another origin: the token must be typed again.
    await user.clear(url);
    await user.type(url, "https://169.254.169.254");
    expect(within(dialog).getByText(/saisissez à nouveau le jeton/i)).toBeTruthy();
    expect(save).toHaveProperty("disabled", true);
    await user.type(within(dialog).getByLabelText("Jeton de service"), "new-secret-token");
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    expect(await within(dialog).findByText(/adresse refusée/i)).toBeTruthy();
    expect(puts).toEqual([{ baseUrl: "https://169.254.169.254", token: "new-secret-token" }]);
  });
});
