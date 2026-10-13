import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { detail, LOT_A, LOT_B, mockContext, mockWorkflow, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { ClientUser } from "@/features/shell/types";
import { ValidationPage } from "./ValidationPage";

const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/validation",
  useSearchParams: () => new URLSearchParams(search),
}));

const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" as const }] };

beforeEach(() => {
  replace.mockClear();
  search = "";
  mockContext();
});

function renderPage(user = analyst) {
  return renderWithProviders(<ValidationPage />, { user, withContext: true });
}

describe("ValidationPage", () => {
  it("shows readable last actions with the actor, the raw code as tooltip, and a short, non wrapping batch code", async () => {
    mockWorkflow({ items: [{ ...LOT_A, lastAction: { label: "workflow.published", at: "2026-03-10T08:00:00Z", actor: "Alice Chief" }, periodStart: "2026-03-02", periodEnd: "2026-03-08" }, { ...LOT_B, lastAction: { label: "workflow.something_new", at: "2026-03-10T08:00:00Z", actor: null } }] } as never);
    renderPage();
    const table = await screen.findByRole("table", { name: "Lots à traiter" });
    const published = within(table).getByText("Publié par Alice Chief");
    expect(published).toHaveAttribute("title", "workflow.published");
    expect(within(table).getByText("workflow.something_new")).toBeInTheDocument();
    expect(within(table).getByText("du 2 au 8 mars 2026")).toBeInTheDocument();
    expect(within(table).getByText("S11").closest("td")).toHaveClass("val-code");
  });

  it("lists the batches with their state and shows the first one", async () => {
    mockWorkflow();
    renderPage();
    const table = await screen.findByRole("table", { name: "Lots à traiter" });
    expect(within(table).getByText("S11")).toBeInTheDocument();
    expect(within(table).getByText("S12")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "S11" })).toBeInTheDocument();
    // The provisional banner is present because some submissions are not validated (R-VW-1).
    expect(screen.getByTestId("data-state-banner")).toBeInTheDocument();
  });

  it("offers only the transitions the server allows and sends the expected version", async () => {
    const state = mockWorkflow({ details: { d1: detail(LOT_A, [{ to: "under_review", requireReason: false }]), d2: detail(LOT_B) } });
    renderPage();
    const submit = await screen.findByRole("button", { name: "Soumettre au siège" });
    expect(screen.queryByRole("button", { name: "Valider le lot" })).not.toBeInTheDocument();
    await userEvent.click(submit);
    await waitFor(() => expect(state.transitions).toEqual([{ to: "under_review", expectedVersion: 3 }]));
  });

  it("explains why nothing can be done when the server allows no transition", async () => {
    mockWorkflow();
    renderPage();
    expect(await screen.findByText(/Aucune action disponible pour votre rôle sur ce lot/)).toBeInTheDocument();
    expect(screen.getByText("En attente de l'équipe pays")).toBeInTheDocument();
  });

  it("requires a reason to reject a batch under review", async () => {
    search = "lot=d2";
    const state = mockWorkflow({
      details: { d1: detail(LOT_A), d2: detail(LOT_B, [{ to: "validated", requireReason: false }, { to: "rejected", requireReason: true }]) },
    });
    renderPage(ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Rejeter" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rejeter" }));
    expect(within(dialog).getByText(/Indiquez un motif/)).toBeInTheDocument();
    expect(state.transitions).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText("Motif (obligatoire)"), "Totaux incohérents");
    await userEvent.click(within(dialog).getByRole("button", { name: "Rejeter" }));
    await waitFor(() => expect(state.transitions).toEqual([{ to: "rejected", reason: "Totaux incohérents", expectedVersion: 1 }]));
  });

  it("publishing states that no export is triggered", async () => {
    search = "lot=d1";
    const validated = { ...LOT_A, state: "validated" as const };
    mockWorkflow({ items: [validated], details: { d1: detail(validated, [{ to: "published", requireReason: false }]) } });
    renderPage(ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Publier" }));
    expect(await screen.findByText(/Elle ne déclenche pas d'envoi externe/)).toBeInTheDocument();
  });

  it("shows the conflict message when the batch changed meanwhile", async () => {
    const state = mockWorkflow({ details: { d1: detail(LOT_A, [{ to: "under_review", requireReason: false }]), d2: detail(LOT_B) } });
    server.use(
      http.post("*/api/core/datasets/:id/transitions", () => HttpResponse.json({ error: { code: "conflict", message: "stale", details: { reason: "version_mismatch", currentVersion: 4 } } }, { status: 409 })),
    );
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Soumettre au siège" }));
    expect(await screen.findByText("Ce lot a changé depuis votre dernière lecture.")).toBeInTheDocument();
    expect(state.transitions).toHaveLength(0);
  });

  it("posts a batch-level comment and resolves a thread", async () => {
    const state = mockWorkflow();
    renderPage();
    expect(await screen.findByText("Please check the totals for week 11.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Commentaire"), "Totals fixed");
    await userEvent.click(screen.getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(state.comments).toContainEqual({ body: "Totals fixed", level: "dataset" }));
    await userEvent.click(screen.getByRole("button", { name: "Marquer comme résolu" }));
    await waitFor(() => expect(state.comments).toContainEqual({ resolved: true }));
  });

  it("applies a state filter from a counter and keeps it in the URL", async () => {
    mockWorkflow();
    renderPage();
    const counter = await screen.findAllByRole("button", { pressed: false });
    const underReview = counter.find((b) => within(b).queryByText("En revue"));
    expect(underReview).toBeDefined();
    await userEvent.click(underReview as HTMLElement);
    expect(replace).toHaveBeenCalledWith("/validation?state=under_review", { scroll: false });
  });

  it("opens the batch given in the deep link", async () => {
    search = "lot=d2";
    mockWorkflow();
    renderPage();
    expect(await screen.findByRole("heading", { name: "S12" })).toBeInTheDocument();
  });

  it("shows an empty state with a way to clear the filter", async () => {
    search = "state=validated";
    mockWorkflow({ items: [] });
    renderPage();
    expect(await screen.findByText(/Aucun lot dans l'état/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Effacer le filtre" }));
    expect(replace).toHaveBeenCalledWith("/validation", { scroll: false });
  });

  it("shows the business columns of the records first, with form choice labels", async () => {
    mockWorkflow();
    server.use(
      http.get("*/api/core/datasets/:id/records", () =>
        HttpResponse.json({
          items: [
            {
              submissionId: "aaaaaaaa-1111-4111-8111-111111111111",
              submittedAt: "2026-03-04T09:30:00Z",
              eventAt: "2026-03-04T09:00:00Z",
              site: { code: "MJ-PORT", name: "Port de Mahajanga" },
              direction: { field: "direction", value: "entry", label: { fr: "Entrée", en: "Entry" } },
              origin: { field: "origin_group", value: "boeny", label: { fr: "Boeny", en: "Boeny" } },
              destination: null,
              commentCount: 2,
              openThreads: 1,
            },
          ],
          total: 1,
        }),
      ),
    );
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: "Enregistrements" }));
    const table = await screen.findByRole("table", { name: "1 enregistrement" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers.slice(0, 6)).toEqual(["Date de soumission", "Point de suivi", "Direction", "Origine", "Destination", "Enregistrement"]);
    expect(within(table).getByText("Port de Mahajanga")).toHaveAttribute("title", "MJ-PORT");
    expect(within(table).getByText("Entrée")).toBeInTheDocument();
    expect(within(table).getByText("Boeny")).toBeInTheDocument();
    expect(within(table).getByText("Non renseigné")).toBeInTheDocument();
    expect(within(table).getByText("aaaaaaaa")).toBeInTheDocument();
  });

  it("shows the current state of a batch whose transitions were not journaled", async () => {
    search = "lot=d2";
    mockWorkflow();
    server.use(
      http.get("*/api/core/datasets/:id/history", () =>
        HttpResponse.json({ items: [{ at: "2026-03-12T10:00:00Z", actor: null, action: "dataset.state_current", from: null, to: "under_review", reason: null, derived: true }] }),
      ),
    );
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: "Historique" }));
    expect(await screen.findByText("État actuel : En revue (les transitions antérieures n'ont pas été journalisées)")).toBeInTheDocument();
  });

  it("shows the state transitions of a batch in its history", async () => {
    mockWorkflow();
    server.use(
      http.get("*/api/core/datasets/:id/history", ({ params }) =>
        HttpResponse.json({
          items:
            params.id === "d1"
              ? [
                  { at: "2026-03-12T10:00:00Z", actor: "Alice Chief", action: "dataset.transition", from: "ingested", to: "provisional", reason: "Données reçues" },
                  { at: "2026-03-11T10:00:00Z", actor: null, action: "dataset.create", from: null, to: "ingested", reason: null },
                ]
              : [],
        }),
      ),
    );
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: "Historique" }));
    const timeline = await screen.findByRole("list", { name: "Historique du lot" });
    expect(within(timeline).getByText("Alice Chief : Reçu → Provisoire")).toBeInTheDocument();
    expect(within(timeline).getByText("Motif : Données reçues")).toBeInTheDocument();
    expect(within(timeline).getByText("Système : lot créé")).toBeInTheDocument();
    expect(screen.queryByText("Aucun événement enregistré.")).not.toBeInTheDocument();
  });

  it("shows an error state with retry", async () => {
    mockWorkflow();
    server.use(http.get("*/api/core/datasets", () => HttpResponse.json({ error: { code: "internal", message: "x" } }, { status: 500 })));
    renderPage();
    expect(await screen.findByText("Impossible de charger les lots.", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  describe("automatic batching", () => {
    const RULE = { period: "week", splitBy: "form", timezone: "Indian/Antananarivo", autoCreate: true, initialState: "provisional", labelPattern: "{project}-{period}-{split}" };
    function mockBatching(status: Partial<{ unbatched: number; canConfigure: boolean; rule: typeof RULE }> = {}) {
      const calls = { runs: [] as unknown[], updates: [] as { query: string | null; body: unknown }[] };
      server.use(
        http.get("*/api/core/datasets/batching", () =>
          HttpResponse.json({ projectId: PROJECT.id, rule: status.rule ?? RULE, isDefault: true, unbatched: status.unbatched ?? 42, canConfigure: status.canConfigure ?? false }),
        ),
        http.post("*/api/core/datasets/batching/run", async ({ request }) => {
          calls.runs.push(await request.json());
          return HttpResponse.json({ projectId: PROJECT.id, candidates: 42, attached: 42, created: [{ id: "d9", code: "FMP-2026-2026-W10-mpx", followUpOf: null }], datasets: 1, unbatched: 0 });
        }),
        http.put("*/api/core/datasets/batching", async ({ request }) => {
          const body = (await request.json()) as typeof RULE;
          calls.updates.push({ query: new URL(request.url).searchParams.get("projectId"), body });
          if (!body.labelPattern.includes("{split}")) {
            return HttpResponse.json(
              { error: { code: "validation_failed", message: "Invalid batching rule", details: [{ path: ["labelPattern"], message: "x" }] } },
              { status: 422 },
            );
          }
          return HttpResponse.json({ projectId: PROJECT.id, rule: body, isDefault: false, unbatched: 0, canConfigure: true });
        }),
      );
      return calls;
    }

    it("shows the submissions in no batch and groups them on demand", async () => {
      mockWorkflow();
      const calls = mockBatching();
      renderPage();
      const panel = await screen.findByRole("region", { name: "Regroupement en lots" });
      expect(within(panel).getByText("42 soumissions sans lot")).toBeInTheDocument();
      expect(within(panel).getByText(/Règle : hebdomadaire, un lot par formulaire/)).toBeInTheDocument();
      // An analyst may run the rule but not change it (canConfigure comes from the server).
      expect(within(panel).queryByRole("button", { name: "Modifier la règle" })).not.toBeInTheDocument();
      await userEvent.click(within(panel).getByRole("button", { name: "Regrouper maintenant" }));
      await waitFor(() => expect(calls.runs).toEqual([{ projectId: PROJECT.id }]));
      expect(await screen.findByText("42 soumissions rattachées · 1 lot créé")).toBeInTheDocument();
    });

    it("disables the run when every submission is in a batch", async () => {
      mockWorkflow();
      mockBatching({ unbatched: 0 });
      renderPage();
      const panel = await screen.findByRole("region", { name: "Regroupement en lots" });
      expect(within(panel).getByText("Toutes les soumissions reçues sont dans un lot.")).toBeInTheDocument();
      expect(within(panel).getByRole("button", { name: "Regrouper maintenant" })).toBeDisabled();
    });

    it("shows no panel to a caller the server refuses", async () => {
      mockWorkflow();
      server.use(http.get("*/api/core/datasets/batching", () => HttpResponse.json({ error: { code: "forbidden", message: "Not allowed" } }, { status: 403 })));
      renderPage();
      expect(await screen.findByRole("table", { name: "Lots à traiter" })).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Regroupement en lots" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Regrouper maintenant" })).not.toBeInTheDocument();
    });

    it("lets a project manager edit the rule and shows the field the server refuses", async () => {
      mockWorkflow();
      const calls = mockBatching({ canConfigure: true });
      renderPage(ADMIN);
      const panel = await screen.findByRole("region", { name: "Regroupement en lots" });
      await userEvent.click(within(panel).getByRole("button", { name: "Modifier la règle" }));
      const dialog = await screen.findByRole("dialog", { name: "Règle de regroupement" });
      await userEvent.selectOptions(within(dialog).getByLabelText("Période"), "month");
      const pattern = within(dialog).getByLabelText("Modèle de code des lots");
      await userEvent.clear(pattern);
      await userEvent.type(pattern, "LOT-{{period}");
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      expect(await within(dialog).findByText("La règle est invalide : vérifiez les champs signalés.")).toBeInTheDocument();
      expect(within(dialog).getByLabelText("Modèle de code des lots")).toHaveAttribute("aria-invalid", "true");

      await userEvent.selectOptions(within(dialog).getByLabelText("Découpage"), "none");
      await userEvent.clear(pattern);
      await userEvent.type(pattern, "LOT-{{period}-{{split}");
      await userEvent.click(within(dialog).getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(calls.updates.at(-1)).toEqual({ query: PROJECT.id, body: { ...RULE, period: "month", splitBy: "none", labelPattern: "LOT-{period}-{split}" } });
      expect(await screen.findByText("Règle de regroupement enregistrée")).toBeInTheDocument();
    });

    it("tells in the history that a batch was created by the weekly rule", async () => {
      mockWorkflow();
      server.use(
        http.get("*/api/core/datasets/:id/history", () =>
          HttpResponse.json({
            items: [
              { at: "2026-03-12T10:15:00Z", actor: null, action: "dataset.auto_attach", from: null, to: null, reason: null, details: { attached: 12, rule: { period: "week", splitBy: "form" } } },
              { at: "2026-03-12T10:15:00Z", actor: null, action: "dataset.auto_create", from: null, to: "provisional", reason: null, details: { state: "provisional", rule: { period: "week", splitBy: "form", timezone: "Indian/Antananarivo" }, followUpOf: null } },
            ],
          }),
        ),
      );
      renderPage();
      await userEvent.click(await screen.findByRole("tab", { name: "Historique" }));
      const timeline = await screen.findByRole("list", { name: "Historique du lot" });
      expect(within(timeline).getByText("Lot créé automatiquement (règle hebdomadaire)")).toBeInTheDocument();
      expect(within(timeline).getByText("12 soumissions rattachées automatiquement")).toBeInTheDocument();
    });
  });
});
