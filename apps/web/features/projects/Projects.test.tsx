import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT } from "@/test-utils/fixtures";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { ProjectSheet } from "./ProjectSheet";
import { ProjectsPage } from "./ProjectsPage";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push }),
  usePathname: () => "/projects",
  useSearchParams: () => new URLSearchParams(""),
}));

const ACTIVE = { ...PROJECT, status: "active", description: "Synthetic project" };
const OLD = { ...PROJECT, id: "p0000000-0000-4000-8000-000000000009", code: "old-2024", name: "Old campaign", status: "archived", description: null };

function mockSheet(rounds: unknown[], seen: { rounds: unknown[]; patches: unknown[] }) {
  let items = rounds;
  server.use(
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [ACTIVE, OLD] })),
    http.get("*/api/core/periods", () => HttpResponse.json({ items })),
    http.get("*/api/core/projects/:id", () => HttpResponse.json(ACTIVE)),
    http.patch("*/api/core/projects/:id", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.patches.push(body);
      return HttpResponse.json({ ...ACTIVE, ...body });
    }),
    http.get("*/api/core/projects/:id/rounds", () => HttpResponse.json({ items })),
    http.post("*/api/core/projects/:id/rounds", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.rounds.push(body);
      const saved = { id: (body.id as string | undefined) ?? "round-1", ...body };
      items = [saved];
      return HttpResponse.json(saved, { status: body.id ? 200 : 201 });
    }),
    http.get("*/api/ingestion/forms", () => HttpResponse.json({ items: [{ assetUid: "aFMR", name: { fr: "Registre des flux", en: "Flow register" }, versions: [{ number: 2 }] }] })),
    http.get("*/api/analytics/sites", () => HttpResponse.json({ items: [{ id: "s1", shortName: "Port", name: { fr: "Port de Mahajanga", en: "Mahajanga port" } }] })),
    http.get("*/api/analytics/dashboards", () => HttpResponse.json({ items: [] })),
  );
}

beforeEach(() => push.mockClear());

describe("Projects list", () => {
  it("lists active projects, hides archived ones until asked, and never offers a deletion", async () => {
    mockSheet([], { rounds: [], patches: [] });
    renderWithProviders(<ProjectsPage />, { user: ADMIN, withContext: true });
    expect(await screen.findByRole("link", { name: ACTIVE.name })).toHaveAttribute("href", `/projects/${ACTIVE.id}`);
    expect(screen.queryByText("Old campaign")).not.toBeInTheDocument();
    await userEvent.click(await screen.findByLabelText("Afficher aussi les projets archivés"));
    expect(await screen.findByText("Old campaign")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rétablir Old campaign" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Archiver ${ACTIVE.name}` })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Supprimer/ })).not.toBeInTheDocument();
  });

  it("archives a project after confirmation, with a message that nothing is deleted", async () => {
    const seen = { rounds: [], patches: [] as unknown[] };
    mockSheet([], seen);
    renderWithProviders(<ProjectsPage />, { user: ADMIN, withContext: true });
    await userEvent.click(await screen.findByRole("button", { name: `Archiver ${ACTIVE.name}` }));
    const dialog = await screen.findByRole("dialog", { name: "Archiver le projet" });
    expect(within(dialog).getByText(/Rien n'est supprimé/)).toBeInTheDocument();
    expect(seen.patches).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Archiver" }));
    await waitFor(() => expect(seen.patches).toEqual([{ status: "archived" }]));
  });

  it("shows a reader the projects without the create, edit and archive actions", async () => {
    mockSheet([], { rounds: [], patches: [] });
    renderWithProviders(<ProjectsPage />, { user: ANALYST, withContext: true });
    expect(await screen.findByRole("link", { name: ACTIVE.name })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nouveau projet" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Modifier ${ACTIVE.name}` })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Archiver ${ACTIVE.name}` })).not.toBeInTheDocument();
  });
});

describe("Project sheet", () => {
  it("guides a project without round to its first round, and creates it without asking for an identifier", async () => {
    const seen = { rounds: [] as unknown[], patches: [] };
    mockSheet([], seen);
    renderWithProviders(<ProjectSheet projectId={ACTIVE.id} />, { user: ADMIN, withContext: true });
    expect(await screen.findByRole("heading", { level: 1, name: ACTIVE.name })).toBeInTheDocument();
    expect(await screen.findByText(/Étape suivante : créez le premier round/)).toBeInTheDocument();
    // What is really attached, from the same APIs as the screens.
    expect(await screen.findByText("Registre des flux")).toBeInTheDocument();
    expect(await screen.findByText("Port de Mahajanga")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Créer le premier round" }));
    const dialog = await screen.findByRole("dialog", { name: "Nouveau round" });
    expect(within(dialog).queryByLabelText(/Identifiant/)).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Nom du round/), "Round 1");
    await userEvent.type(within(dialog).getByLabelText(/Date de début/), "2026-02-01");
    await userEvent.type(within(dialog).getByLabelText(/Date de fin/), "2026-01-01");
    await userEvent.click(within(dialog).getByRole("button", { name: "Créer le round" }));
    expect(await within(dialog).findByText("La date de fin ne peut pas précéder la date de début.")).toBeInTheDocument();
    expect(seen.rounds).toHaveLength(0);

    await userEvent.clear(within(dialog).getByLabelText(/Date de fin/));
    await userEvent.type(within(dialog).getByLabelText(/Date de fin/), "2026-02-28");
    await userEvent.click(within(dialog).getByRole("button", { name: "Créer le round" }));
    await waitFor(() => expect(seen.rounds).toEqual([{ label: "Round 1", from: "2026-02-01", to: "2026-02-28", status: "planned" }]));
    expect(await screen.findByRole("rowheader", { name: "Round 1" })).toBeInTheDocument();
  });

  it("opens the figures of one round on the dashboard", async () => {
    mockSheet([{ id: "round-2", label: "Round 2", from: "2026-02-01", to: "2026-02-28", status: "ongoing" }], { rounds: [], patches: [] });
    renderWithProviders(<ProjectSheet projectId={ACTIVE.id} />, { user: ADMIN, withContext: true });
    await userEvent.click(await screen.findByRole("button", { name: "Voir les chiffres de Round 2" }));
    expect(push).toHaveBeenCalledWith("/");
    expect(screen.getByText("1 février - 28 février 2026")).toBeInTheDocument();
    expect(screen.queryByText(/Étape suivante/)).not.toBeInTheDocument();
  });
});
