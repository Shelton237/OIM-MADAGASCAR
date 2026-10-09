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

  it("shows an error state with retry", async () => {
    mockWorkflow();
    server.use(http.get("*/api/core/datasets", () => HttpResponse.json({ error: { code: "internal", message: "x" } }, { status: 500 })));
    renderPage();
    expect(await screen.findByText("Impossible de charger les lots.", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });
});
