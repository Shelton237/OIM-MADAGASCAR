import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { AiSettings } from "./AiSettings";

const STORED = {
  configured: true,
  protocol: "openai_chat",
  endpoint: "https://ai.example.org/v1",
  model: "model-x",
  apiVersion: null,
  timeoutSeconds: 60,
  maxOutputTokens: 2000,
  temperature: 0.2,
  credentialsSet: true,
  credentialsHint: "9999",
  updatedAt: "2026-10-01T10:00:00Z",
};

interface Seen {
  puts: unknown[];
  tests: number;
  projectPuts: unknown[];
}

function mockAi(test: { ok: boolean; latencyMs: number; model: string | null; error?: string; message?: string } = { ok: true, latencyMs: 420, model: "gpt-x-2026" }): Seen {
  const seen: Seen = { puts: [], tests: 0, projectPuts: [] };
  server.use(
    http.get("*/api/integrations/ai/provider", () => HttpResponse.json(STORED)),
    http.put("*/api/integrations/ai/provider", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.puts.push(body);
      const rest = { ...body };
      delete rest.apiKey; // write-only: never echoed
      return HttpResponse.json({ ...STORED, ...rest, credentialsHint: "0000" });
    }),
    http.post("*/api/integrations/ai/provider/test", () => {
      seen.tests++;
      return HttpResponse.json(test);
    }),
    http.get("*/api/integrations/projects/:id/ai", ({ params }) => HttpResponse.json({ projectId: params.id, enabled: false, context: null })),
    http.put("*/api/integrations/projects/:id/ai", async ({ request, params }) => {
      const body = (await request.json()) as { enabled?: boolean; context?: unknown };
      seen.projectPuts.push(body);
      return HttpResponse.json({ projectId: params.id, enabled: body.enabled ?? false, context: body.context ?? null });
    }),
  );
  return seen;
}

beforeEach(() => {
  mockContext();
});

describe("AI provider settings", () => {
  it("shows the fields of each protocol with their own help and placeholders", async () => {
    mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const protocol = await screen.findByLabelText("Type de fournisseur");
    expect(protocol).toHaveValue("openai_chat");
    expect(screen.getByLabelText("Modèle")).toHaveValue("model-x");
    expect(screen.queryByLabelText("Version d'API (facultatif)")).not.toBeInTheDocument();

    await userEvent.selectOptions(protocol, "azure_openai");
    expect(screen.getByLabelText("Nom du déploiement")).toBeInTheDocument();
    expect(screen.getByLabelText("Version d'API (facultatif)")).toHaveAttribute("placeholder", "2024-10-21");
    expect(screen.getByLabelText("Adresse du service")).toHaveAttribute("placeholder", "https://NOM-RESSOURCE.openai.azure.com");
    expect(screen.getByText(/en-tête api-key/)).toBeInTheDocument();

    await userEvent.selectOptions(protocol, "anthropic");
    expect(screen.queryByLabelText("Version d'API (facultatif)")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Adresse du service")).toHaveAttribute("placeholder", "https://api.anthropic.com");
    expect(screen.getByLabelText("Modèle")).toHaveAttribute("placeholder", "claude-sonnet-5-5");
    expect(screen.getByText(/en-tête x-api-key/)).toBeInTheDocument();
  });

  it("never displays the key: an empty password field and the last characters only", async () => {
    mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const key = await screen.findByLabelText("Clé d'API");
    expect(key).toHaveValue("");
    expect(key).toHaveAttribute("type", "password");
    expect(screen.getByText("Clé enregistrée · se termine par 9999")).toBeInTheDocument();
  });

  it("requires a new key when the endpoint moves to another origin, then sends it", async () => {
    const seen = mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const form = await screen.findByRole("form", { name: "Fournisseur" });
    const endpoint = within(form).getByLabelText("Adresse du service");
    await userEvent.clear(endpoint);
    await userEvent.type(endpoint, "https://other.example.org/v1");
    expect(within(form).getByText("L'adresse a changé de domaine : saisissez la clé de ce service ou supprimez la clé enregistrée.")).toBeInTheDocument();
    const save = within(form).getByRole("button", { name: "Enregistrer" });
    expect(save).toBeDisabled();
    // The connection test only runs on the saved configuration.
    expect(within(form).getByRole("button", { name: "Tester la connexion" })).toBeDisabled();

    await userEvent.type(within(form).getByLabelText("Clé d'API"), "sk-new-synthetic-key-0000");
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(seen.puts).toHaveLength(1));
    expect(seen.puts[0]).toEqual({
      protocol: "openai_chat",
      endpoint: "https://other.example.org/v1",
      model: "model-x",
      apiKey: "sk-new-synthetic-key-0000",
      timeoutSeconds: 60,
      maxOutputTokens: 2000,
      temperature: 0.2,
    });
    await waitFor(() => expect(within(form).getByLabelText("Clé d'API")).toHaveValue(""));
  });

  it("keeps the key on the same origin and sends no key field", async () => {
    const seen = mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const form = await screen.findByRole("form", { name: "Fournisseur" });
    const model = within(form).getByLabelText("Modèle");
    await userEvent.clear(model);
    await userEvent.type(model, "model-y");
    await userEvent.click(within(form).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(seen.puts).toHaveLength(1));
    expect(seen.puts[0]).not.toHaveProperty("apiKey");
  });

  it("tests the saved connection and shows the result", async () => {
    const seen = mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    await userEvent.click(await screen.findByRole("button", { name: "Tester la connexion" }));
    await waitFor(() => expect(seen.tests).toBe(1));
    expect(await screen.findByText("Connexion réussie · gpt-x-2026 · 420 ms")).toBeInTheDocument();
  });

  it("explains a refused key", async () => {
    mockAi({ ok: false, latencyMs: 80, model: "model-x", error: "unauthorized", message: "Provider answered HTTP 401: invalid key" });
    renderWithProviders(<AiSettings />, { user: ADMIN });
    await userEvent.click(await screen.findByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByText("Clé refusée par le fournisseur")).toBeInTheDocument();
    expect(screen.getByText("Détail : Provider answered HTTP 401: invalid key")).toBeInTheDocument();
  });
});

describe("AI settings of a project", () => {
  it("allows AI for the selected project and saves its drafting context", async () => {
    const seen = mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const form = await screen.findByRole("form", { name: "Projets : autorisation et contexte de rédaction" });
    expect(await within(form).findByLabelText("Projet")).toHaveValue(PROJECT.id);
    const allow = await within(form).findByLabelText("Autoriser l'assistance IA pour ce projet");
    expect(allow).not.toBeChecked();
    await userEvent.click(allow);
    await userEvent.type(within(form).getByLabelText("Contexte pour la rédaction (français)"), "Public : bailleurs.");
    expect(within(form).getByText("19 / 2000 caractères")).toBeInTheDocument();
    await userEvent.click(within(form).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(seen.projectPuts).toEqual([{ enabled: true, context: { fr: "Public : bailleurs.", en: null, mg: null, examples: null } }]));
  });

  it("saves a Malagasy context and style examples per language (ADR-0030)", async () => {
    const seen = mockAi();
    renderWithProviders(<AiSettings />, { user: ADMIN });
    const form = await screen.findByRole("form", { name: "Projets : autorisation et contexte de rédaction" });
    await userEvent.type(await within(form).findByLabelText("Contexte pour la rédaction (malagasy)"), "Mpamatsy vola sy mpiara-miombon'antoka.");
    await userEvent.click(within(form).getByText("Exemples de style (facultatif)"));
    await userEvent.type(within(form).getByLabelText("Exemple de style (malagasy)"), "Nandritra ny vanim-potoana, nijanona ho marin-toerana ny fifamoivoizana.");
    await userEvent.click(within(form).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(seen.projectPuts).toEqual([
        {
          context: {
            fr: null,
            en: null,
            mg: "Mpamatsy vola sy mpiara-miombon'antoka.",
            examples: { fr: null, en: null, mg: "Nandritra ny vanim-potoana, nijanona ho marin-toerana ny fifamoivoizana." },
          },
        },
      ]),
    );
  });
});
