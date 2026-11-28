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

  it("lays the batch out as the reference mock-up: state first in the list, facts strip, tabs, then the actions", async () => {
    mockWorkflow();
    renderPage();
    const table = await screen.findByRole("table", { name: "Lots à traiter" });
    // The project is in context: its column would repeat the same name on every row.
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Lot", "Statut", "Période", "Soumissions", "Dernière action"]);

    const article = (await screen.findByRole("heading", { name: "S11" })).closest("article") as HTMLElement;
    const facts = article.querySelector(".val-facts") as HTMLElement;
    expect(within(facts).getByText(PROJECT.name)).toBeInTheDocument();
    expect(within(facts).getByText("Semaine 11")).toBeInTheDocument();
    expect(within(article).getAllByRole("tab").map((x) => x.textContent)).toEqual(["Enregistrements", "Échanges", "Historique"]);
    // The discussion stays the tab shown on opening.
    expect(within(article).getByRole("tab", { name: "Échanges" })).toHaveAttribute("aria-selected", "true");
    // The actions come after the content of the batch, under their heading.
    const actions = within(article).getByRole("group", { name: "Actions sur le lot" });
    expect(within(article).getByText("Actions disponibles selon votre rôle")).toBeInTheDocument();
    expect(within(article).getByRole("tablist").compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(screen.getByRole("heading", { level: 1, name: "Validation des données" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voir les rapports" })).toHaveAttribute("href", "/reports");
  });

  it("searches a batch on the server by its code or name, and shows the forms a batch comes from", async () => {
    mockWorkflow({ details: { d1: { ...detail(LOT_A), sources: ["FMR - Registre des flux"] }, d2: detail(LOT_B) } });
    const asked: string[] = [];
    server.use(
      http.get("*/api/core/datasets", ({ request }) => {
        const q = new URL(request.url).searchParams.get("q") ?? "";
        asked.push(q);
        const list = q ? [] : [LOT_A, LOT_B];
        return HttpResponse.json({ items: list, total: list.length });
      }),
    );
    renderPage();
    const article = (await screen.findByRole("heading", { name: "S11" })).closest("article") as HTMLElement;
    const facts = article.querySelector(".val-facts") as HTMLElement;
    expect(within(facts).getByText("Provenance")).toBeInTheDocument();
    expect(within(facts).getByText("FMR - Registre des flux")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Rechercher un lot"), "zzz");
    expect(await screen.findByText("Aucun lot ne correspond à « zzz ».")).toBeInTheDocument();
    expect(asked).toContain("zzz");
    await userEvent.click(screen.getByRole("button", { name: "Effacer la recherche" }));
    expect(await screen.findByRole("table", { name: "Lots à traiter" })).toBeInTheDocument();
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

  describe("data trust (ADR-0019)", () => {
    const RECORD = {
      submissionId: "bbbbbbbb-2222-4222-8222-222222222222",
      submittedAt: "2026-03-04T09:30:00Z",
      site: null,
      direction: null,
      origin: null,
      destination: null,
      commentCount: 0,
      openThreads: 0,
      qualityFlags: ["incomplete", "range:personnes", "location_from_point"],
      completeness: 0.5,
      delayHours: 30,
      duplicateOf: null,
    };

    it("shows the quality flags of each record and filters the records with an anomaly", async () => {
      mockWorkflow();
      const queries: (string | null)[] = [];
      server.use(
        http.get("*/api/core/datasets/:id/records", ({ request }) => {
          const anomalies = new URL(request.url).searchParams.get("anomalies");
          queries.push(anomalies);
          return HttpResponse.json(anomalies === "true" ? { items: [], total: 0 } : { items: [RECORD], total: 1 });
        }),
      );
      renderPage();
      await userEvent.click(await screen.findByRole("tab", { name: "Enregistrements" }));
      const table = await screen.findByRole("table", { name: "1 enregistrement" });
      expect(within(table).getByRole("columnheader", { name: "Qualité" })).toBeInTheDocument();
      expect(within(table).getByText("Incomplet")).toBeInTheDocument();
      expect(within(table).getByText("Hors plage : personnes").closest("[title]")).toHaveAttribute("title", "range:personnes");
      expect(within(table).getByText("Lieu déduit du point GPS")).toBeInTheDocument();

      await userEvent.click(screen.getByRole("checkbox", { name: "Seulement les enregistrements avec anomalie" }));
      expect(await screen.findByText("Aucun enregistrement avec anomalie dans ce lot.")).toBeInTheDocument();
      expect(queries).toContain("true");
      // The filter stays available to go back to every record.
      expect(screen.getByRole("checkbox", { name: "Seulement les enregistrements avec anomalie" })).toBeChecked();
    });

    it("shows the anomaly counts, the frozen composition and the 'changed after validation' banner", async () => {
      const changed = {
        ...detail({ ...LOT_B, changedAfterValidationAt: "2026-03-15T10:00:00Z", compositionSha256: "abcdef0123456789abcdef", frozenAt: null }),
        anomalies: { records: 3, byFlag: [{ flag: "duplicate_suspected", count: 2 }, { flag: "outlier:age", count: 1 }] },
        composition: { count: 79, sha256: "ffff", matchesSnapshot: false },
      };
      const frozen = {
        ...detail({ ...LOT_A, state: "validated", provisional: false, frozenAt: "2026-03-12T10:00:00Z", compositionSha256: "0123456789abcdef0123" }),
        anomalies: { records: 0, byFlag: [] },
        composition: { count: 120, sha256: "0123456789abcdef0123", matchesSnapshot: true },
      };
      search = "lot=d2";
      mockWorkflow({ details: { d1: frozen as never, d2: changed as never } });
      renderPage();
      expect(await screen.findByText(/Modifié après validation : des enregistrements de ce lot ont changé dans KoBo le/)).toBeInTheDocument();
      expect(screen.getByText("3 enregistrements avec anomalie")).toBeInTheDocument();
      expect(screen.getByText("Doublon suspecté (2)")).toBeInTheDocument();
      expect(screen.getByText("Valeur atypique : age (1)")).toBeInTheDocument();
      expect(screen.getByText("Non figée : la composition est figée à la validation.")).toBeInTheDocument();
    });

    it("shows a frozen composition with its fingerprint", async () => {
      const frozen = {
        ...detail({ ...LOT_A, state: "validated", provisional: false, frozenAt: "2026-03-12T10:00:00Z", compositionSha256: "0123456789abcdef0123" }),
        anomalies: { records: 0, byFlag: [] },
        composition: { count: 120, sha256: "0123456789abcdef0123", matchesSnapshot: true },
      };
      mockWorkflow({ details: { d1: frozen as never, d2: detail(LOT_B) } });
      renderPage();
      const hash = await screen.findByText("0123456789ab");
      expect(hash).toHaveAttribute("title", "Empreinte SHA-256 complète : 0123456789abcdef0123");
      expect(screen.getByText(/Figée le .* : 120 enregistrements/)).toBeInTheDocument();
      expect(screen.queryByText(/Modifié après validation/)).not.toBeInTheDocument();
    });

    it("tells in the history that a KoBo change reopened the batch and when its composition was frozen", async () => {
      mockWorkflow();
      server.use(
        http.get("*/api/core/datasets/:id/history", () =>
          HttpResponse.json({
            items: [
              {
                at: "2026-03-15T10:00:00Z", actor: null, action: "dataset.reopened", from: "validated", to: "under_review", reason: "Modification KoBo après validation",
                details: { state: "under_review", trigger: "source_change", kind: "kobo_revision", touchedCount: 2, submissionIds: [] },
              },
              {
                at: "2026-03-15T10:00:00Z", actor: null, action: "dataset.transition", from: "validated", to: "under_review", reason: "Modification KoBo après validation",
                details: { state: "under_review", trigger: "source_change", kind: "kobo_revision" },
              },
              { at: "2026-03-12T10:00:00Z", actor: "Hana Reviewer", action: "dataset.snapshot", from: null, to: "validated", reason: null, details: { state: "validated", count: 120, sha256: "0123456789abcdef0123" } },
            ],
          }),
        ),
      );
      renderPage();
      await userEvent.click(await screen.findByRole("tab", { name: "Historique" }));
      const timeline = await screen.findByRole("list", { name: "Historique du lot" });
      expect(within(timeline).getByText("Modifié après validation (révision KoBo) : 2 enregistrements touchés")).toBeInTheDocument();
      expect(within(timeline).getByText("Système : Validé → En revue (modification KoBo après validation)")).toBeInTheDocument();
      expect(within(timeline).getAllByText("Motif : modification KoBo après validation")).toHaveLength(1);
      expect(within(timeline).getByText("Composition figée (Validé) : 120 enregistrements, empreinte 0123456789ab")).toBeInTheDocument();
    });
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
      expect(within(panel).getByText("0 soumission sans lot")).toBeInTheDocument();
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
