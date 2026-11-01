import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { ADMIN, ANALYST, renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import type { UserRecord } from "../api";
import { UsersPage } from "./UsersPage";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/users",
}));

const PROJECT = { id: "33333333-3333-4333-8333-333333333333", countryId: "c", code: "FMP-2026", name: "Flow monitoring", description: null, status: "active" };

function user(overrides: Partial<UserRecord>): UserRecord {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    countryId: "c",
    email: "bob@example.org",
    name: "Bob Analyst",
    locale: "fr",
    status: "active",
    authProvider: "local",
    mustChangePassword: false,
    mfaEnabled: false,
    mfaGraceStartedAt: null,
    lastLoginAt: null,
    lockedUntil: null,
    failedLoginCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    memberships: [],
    ...overrides,
  };
}

const alice = user({
  id: ADMIN.id,
  email: ADMIN.email,
  name: ADMIN.name,
  memberships: [{ id: "m-admin", userId: ADMIN.id, projectId: null, role: "administrator", grantedBy: null, createdAt: "2026-01-01T00:00:00Z" }],
});
const bob = user({
  memberships: [
    { id: "m-1", userId: "44444444-4444-4444-8444-444444444444", projectId: PROJECT.id, role: "country_analyst", grantedBy: null, createdAt: "2026-01-01T00:00:00Z" },
  ],
});
const carol = user({ id: "55555555-5555-4555-8555-555555555555", email: "carol@example.org", name: "Carol Gone", status: "disabled" });

function mockLists(items: UserRecord[] = [alice, bob, carol]) {
  server.use(
    http.get("*/api/core/users", ({ request }) => {
      const q = new URL(request.url).searchParams.get("q")?.toLowerCase();
      const list = q ? items.filter((u) => u.name.toLowerCase().includes(q) || u.email.includes(q)) : items;
      return HttpResponse.json({ items: list, total: list.length });
    }),
    http.get("*/api/core/projects", () => HttpResponse.json({ items: [PROJECT] })),
  );
}

describe("UsersPage", () => {
  it("lists users with roles, projects and status", async () => {
    mockLists();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    expect(await screen.findByText("Bob Analyst")).toBeInTheDocument();
    const row = screen.getByText("Bob Analyst").closest("tr") as HTMLElement;
    expect(within(row).getByText("Analyste pays")).toBeInTheDocument();
    expect(within(row).getByText("FMP-2026", { exact: false })).toBeInTheDocument();
    expect(within(row).getByText("Actif")).toBeInTheDocument();
    const gone = screen.getByText("Carol Gone").closest("tr") as HTMLElement;
    expect(within(gone).getByText("Désactivé")).toBeInTheDocument();
    expect(within(gone).getByRole("button", { name: "Réactiver Carol Gone" })).toBeInTheDocument();
  });

  it("shows loading, empty and error states", async () => {
    server.use(http.get("*/api/core/projects", () => HttpResponse.json({ items: [] })));
    server.use(http.get("*/api/core/users", () => HttpResponse.json({ items: [], total: 0 })));
    const { unmount } = renderWithProviders(<UsersPage />, { user: ADMIN });
    expect(screen.getByText("Chargement…")).toBeInTheDocument();
    expect(await screen.findByText("Aucun utilisateur.")).toBeInTheDocument();
    unmount();

    server.use(
      http.get("*/api/core/users", () => HttpResponse.json({ error: { code: "forbidden", message: "no" } }, { status: 403 })),
    );
    renderWithProviders(<UsersPage />, { user: ADMIN });
    expect(await screen.findByText("Vous n'avez pas le droit d'effectuer cette opération.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("filters through the search box", async () => {
    mockLists();
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.type(screen.getByLabelText("Rechercher"), "carol");
    await waitFor(() => expect(screen.queryByText("Bob Analyst")).not.toBeInTheDocument());
    expect(screen.getByText("Carol Gone")).toBeInTheDocument();
  });

  it("does not render management controls to someone without the right (the API refuses anyway)", () => {
    renderWithProviders(<UsersPage />, { user: ANALYST });
    expect(screen.getByRole("alert")).toHaveTextContent("droits nécessaires");
    expect(screen.queryByRole("button", { name: "Créer un utilisateur" })).not.toBeInTheDocument();
  });

  it("creates a user and shows the generated password only once", async () => {
    mockLists();
    let body: unknown;
    server.use(
      http.post("*/api/core/users", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ user: user({ id: "66666666-6666-4666-8666-666666666666", name: "Dan", email: "dan@example.org" }), generatedPassword: "Gen-3rated-Pass!" }, { status: 201 });
      }),
    );
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Créer un utilisateur" }));
    const dialog = await screen.findByRole("dialog", { name: "Créer un utilisateur" });
    await u.type(within(dialog).getByLabelText("Nom complet"), "Dan");
    await u.type(within(dialog).getByLabelText("Adresse électronique"), "dan@example.org");
    await u.click(within(dialog).getByRole("button", { name: "Créer" }));

    const secret = await screen.findByRole("dialog", { name: "Utilisateur créé" });
    expect(within(secret).getByTestId("generated-password")).toHaveTextContent("Gen-3rated-Pass!");
    expect(body).toMatchObject({ email: "dan@example.org", name: "Dan", locale: "fr", mustChangePassword: true });
    expect(body).not.toHaveProperty("password");

    // Escape does not dismiss the one-time secret; only the explicit acknowledgement does.
    await u.keyboard("{Escape}");
    expect(screen.getByTestId("generated-password")).toBeInTheDocument();
    await u.click(within(secret).getByRole("button", { name: "J'ai noté le mot de passe" }));
    expect(screen.queryByTestId("generated-password")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Gen-3rated-Pass!");
  });

  it("shows a duplicate e-mail error inside the open dialog", async () => {
    mockLists();
    server.use(http.post("*/api/core/users", () => HttpResponse.json({ error: { code: "conflict", message: "dup" } }, { status: 409 })));
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Créer un utilisateur" }));
    const dialog = await screen.findByRole("dialog");
    await u.type(within(dialog).getByLabelText("Nom complet"), "Bob 2");
    await u.type(within(dialog).getByLabelText("Adresse électronique"), "bob@example.org");
    await u.click(within(dialog).getByRole("button", { name: "Créer" }));
    expect(await within(dialog).findByText("Cette adresse électronique est déjà utilisée.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("asks for confirmation before disabling and surfaces the last-administrator refusal", async () => {
    mockLists();
    server.use(
      http.patch("*/api/core/users/:id", () =>
        HttpResponse.json({ error: { code: "last_administrator", message: "last" } }, { status: 409 }),
      ),
    );
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Désactiver Bob Analyst" }));
    const confirm = await screen.findByRole("dialog", { name: "Désactiver cet utilisateur ?" });
    await u.click(within(confirm).getByRole("button", { name: "Désactiver" }));
    expect(await within(confirm).findByRole("alert")).toHaveTextContent("au moins un administrateur actif");
    expect(screen.getByRole("dialog", { name: "Désactiver cet utilisateur ?" })).toBeInTheDocument();
  });

  it("disables the user after confirmation", async () => {
    mockLists();
    let patch: unknown;
    server.use(
      http.patch("*/api/core/users/:id", async ({ request }) => {
        patch = await request.json();
        return HttpResponse.json({ ...bob, status: "disabled" });
      }),
    );
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Désactiver Bob Analyst" }));
    const confirm = await screen.findByRole("dialog");
    await u.click(within(confirm).getByRole("button", { name: "Désactiver" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(patch).toEqual({ status: "disabled" });
  });

  it("cannot disable the signed-in administrator from the interface", async () => {
    mockLists();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    const own = screen.getByRole("button", { name: "Désactiver Alice Admin" });
    expect(own).toBeDisabled();
    expect(own).toHaveAccessibleDescription("Vous ne pouvez pas désactiver votre propre compte.");
  });

  it("resets a password and shows the new one once", async () => {
    mockLists();
    server.use(http.post("*/api/core/users/:id/password-reset", () => HttpResponse.json({ generatedPassword: "Fresh-Pass-9!" })));
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Réinitialiser le mot de passe de Bob Analyst" }));
    const confirm = await screen.findByRole("dialog");
    await u.click(within(confirm).getByRole("button", { name: "Mot de passe" }));
    expect(await screen.findByTestId("generated-password")).toHaveTextContent("Fresh-Pass-9!");
  });

  it("grants a role on a project", async () => {
    mockLists();
    let body: unknown;
    server.use(
      http.post("*/api/core/users/:id/memberships", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: "m-2" }, { status: 201 });
      }),
    );
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Bob Analyst");
    await u.click(screen.getByRole("button", { name: "Rôles et projets de Bob Analyst" }));
    const dialog = await screen.findByRole("dialog", { name: "Rôles et projets de Bob Analyst" });
    await u.selectOptions(within(dialog).getByLabelText("Rôle"), "Validateur siège");
    // Project is required for project roles.
    await u.click(within(dialog).getByRole("button", { name: "Attribuer" }));
    expect(await within(dialog).findByText("Choisissez un projet.")).toBeInTheDocument();
    await u.selectOptions(within(dialog).getByLabelText("Projet"), PROJECT.id);
    await u.click(within(dialog).getByRole("button", { name: "Attribuer" }));
    await waitFor(() => expect(body).toEqual({ role: "hq_reviewer", projectId: PROJECT.id }));
  });

  it("blocks removing one's own administrator role in the interface", async () => {
    mockLists();
    const u = userEvent.setup();
    renderWithProviders(<UsersPage />, { user: ADMIN });
    await screen.findByText("Alice Admin");
    await u.click(screen.getByRole("button", { name: "Rôles et projets de Alice Admin" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: /Retirer le rôle Administrateur/ })).toBeDisabled();
  });
});
