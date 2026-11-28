import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { mockContext, PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { evaluateAccess } from "../guard-rules";
import { visibleNav } from "../nav";
import type { ClientUser } from "../types";
import { StateTag } from "../ui/StateTag";
import { AlertsBell } from "./AlertsBell";
import { ContextBar } from "./ContextBar";
import { DataStateBanner } from "./DataStateBanner";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));

const analyst: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "country_analyst" }] };
const manager: ClientUser = { ...ANALYST, memberships: [{ projectId: PROJECT.id, role: "project_manager" }] };

const ALERT = {
  id: "a1",
  projectId: PROJECT.id,
  thresholdName: "Hausse arrivées",
  targetName: "Toliara",
  severity: "warning",
  status: "open",
  raisedAt: "2026-03-01T10:00:00Z",
  acknowledgedAt: null,
};

describe("AlertsBell", () => {
  it("shows the open alert count and acknowledges from the menu", async () => {
    const acks: string[] = [];
    mockContext();
    server.use(
      http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [ALERT], total: 1 })),
      http.post("*/api/analytics/alerts/a1/acknowledge", () => {
        acks.push("a1");
        return HttpResponse.json({});
      }),
    );
    renderWithProviders(<AlertsBell />, { user: manager, withContext: true });
    const bell = await screen.findByRole("button", { name: "1 alerte ouverte" });
    await userEvent.click(bell);
    const menu = await screen.findByRole("group", { name: "Alertes récentes" });
    expect(within(menu).getByText("Hausse arrivées - Toliara")).toBeInTheDocument();
    expect(within(menu).getByRole("link", { name: "Historique des alertes" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("button", { name: /Prendre en compte l'alerte/ }));
    await waitFor(() => expect(acks).toEqual(["a1"]));
  });

  it("closes with Escape and returns focus to the bell", async () => {
    mockContext();
    server.use(http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [], total: 0 })));
    renderWithProviders(<AlertsBell />, { user: analyst, withContext: true });
    const bell = await screen.findByRole("button", { name: "Alertes" });
    await userEvent.click(bell);
    expect(await screen.findByText("Aucune alerte ouverte.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Historique des alertes" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("Aucune alerte ouverte.")).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });
});

describe("ContextBar", () => {
  it("offers the projects of the user, lets them pick a round and shows the role read-only", async () => {
    mockContext([{ id: "r1", label: "Round 1" }, { id: "r2", label: "Round 2" }]);
    renderWithProviders(<ContextBar />, { user: analyst, withContext: true });
    const project = await screen.findByLabelText("Projet");
    await waitFor(() => expect(project).toHaveValue(PROJECT.id));
    const round = screen.getByLabelText("Round");
    await waitFor(() => expect(within(round).getByRole("option", { name: "Round 2" })).toBeInTheDocument());
    await userEvent.selectOptions(round, "r2");
    expect(round).toHaveValue("r2");
    expect(screen.getByText("Analyste pays")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Rôle" })).not.toBeInTheDocument();
  });
});

describe("DataStateBanner", () => {
  it("uses the configured disclaimer of the current language", async () => {
    server.use(http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: { fr: "Texte configuré par l'administrateur" } })));
    renderWithProviders(<DataStateBanner share={0.12} />);
    expect(await screen.findByText(/Texte configuré par l'administrateur/)).toBeInTheDocument();
    expect(screen.getByText(/12 %/)).toBeInTheDocument();
  });

  it("does not repeat the title word when the configured text already starts with it", async () => {
    server.use(http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: { fr: "Provisoire. Les chiffres sont en cours de revue." } })));
    renderWithProviders(<DataStateBanner share={0.5} />);
    expect(await screen.findByText(/Les chiffres sont en cours de revue/)).toBeInTheDocument();
    expect(screen.getAllByText(/Provisoire\./)).toHaveLength(1);
  });

  it("falls back to the default wording and cannot be dismissed", async () => {
    server.use(http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })));
    renderWithProviders(<DataStateBanner />);
    expect(await screen.findByText(/directement de la collecte terrain/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /fermer/i })).not.toBeInTheDocument();
  });

  it("says \"up to\" when the share is the highest of several blocks, not the share of the whole view", async () => {
    server.use(http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })));
    renderWithProviders(<DataStateBanner share={1} upTo />);
    expect(await screen.findByText("Jusqu'à 100 % des soumissions d'un bloc de cette vue ne sont pas encore validées.")).toBeInTheDocument();
    expect(screen.queryByText(/^100 % des soumissions de cette vue/)).not.toBeInTheDocument();
  });

  it("is not drawn when every record is validated", () => {
    server.use(http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })));
    renderWithProviders(<DataStateBanner share={0} />);
    expect(screen.queryByTestId("data-state-banner")).not.toBeInTheDocument();
  });
});

describe("StateTag", () => {
  it("shows the word and a distinct glyph for each state", () => {
    const { container } = renderWithProviders(
      <>
        <StateTag state="ingested" />
        <StateTag state="provisional" />
        <StateTag state="under_review" />
        <StateTag state="validated" />
        <StateTag state="published" />
        <StateTag state="rejected" />
      </>,
    );
    const glyphs = Array.from(container.querySelectorAll(".ui-state-tag > span[aria-hidden]"), (n) => n.textContent);
    expect(new Set(glyphs).size).toBe(6);
    for (const word of ["Reçu", "Provisoire", "En revue", "Validé", "Publié", "Rejeté"]) expect(screen.getByText(word)).toBeInTheDocument();
  });
});

describe("navigation and access hints", () => {
  const keys = (u: ClientUser) => visibleNav(u).map((i) => i.key);

  it("shows validation and reports to members, and administration only to those with an admin right", () => {
    expect(keys(analyst)).toEqual(expect.arrayContaining(["dashboard", "validation", "reports"]));
    expect(keys(analyst)).not.toContain("admin");
    expect(keys(manager)).toContain("admin");
    expect(keys(ADMIN)).toContain("admin");
  });

  it("applies the anyOf rule server side, as a forbidden decision", () => {
    const session = (user: ClientUser) => ({ user, mfaVerified: true, mfaObligation: { status: "none" as const }, expiresAt: new Date(Date.now() + 60_000) });
    expect(evaluateAccess(session(analyst), { anyOf: ["threshold:manage", "form:map"] })).toEqual({ kind: "forbidden" });
    expect(evaluateAccess(session(manager), { anyOf: ["threshold:manage"] })).toEqual({ kind: "ok" });
    expect(evaluateAccess(session(manager), { anyOf: ["user:manage"] })).toEqual({ kind: "forbidden" });
  });
});
