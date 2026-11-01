import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { LoginForm } from "./LoginForm";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  usePathname: () => "/login",
}));

const okBody = (overrides: Record<string, unknown> = {}) => ({
  user: { id: "u1", email: "a@b.org", name: "A", locale: "en", memberships: [] },
  mustChangePassword: false,
  mfaRequired: false,
  expiresAt: new Date(Date.now() + 1000 * 60 * 30).toISOString(),
  ...overrides,
});

async function fill(email = "a@b.org", password = "secret") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Adresse électronique"), email);
  await user.type(screen.getByLabelText("Mot de passe"), password);
  await user.click(screen.getByRole("button", { name: "Se connecter" }));
}

describe("LoginForm", () => {
  beforeEach(() => {
    replace.mockClear();
    refresh.mockClear();
  });

  it("signs in, stores the user language and goes to the requested page", async () => {
    let received: unknown;
    server.use(
      http.post("*/api/core/auth/login", async ({ request }) => {
        received = await request.json();
        return HttpResponse.json(okBody());
      }),
    );
    renderWithProviders(<LoginForm next="/admin/users" />);
    await fill();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/admin/users"));
    expect(received).toEqual({ email: "a@b.org", password: "secret" });
    expect(document.cookie).toContain("mdp_locale=en");
    expect(refresh).toHaveBeenCalled();
  });

  it("ignores an unsafe next parameter", async () => {
    server.use(http.post("*/api/core/auth/login", () => HttpResponse.json(okBody())));
    renderWithProviders(<LoginForm next="https://evil.example/" />);
    await fill();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("sends the user to the password change page when it is mandatory", async () => {
    server.use(http.post("*/api/core/auth/login", () => HttpResponse.json(okBody({ mustChangePassword: true }))));
    renderWithProviders(<LoginForm />);
    await fill();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/change-password"));
  });

  it("sends the user to the second-factor step before anything else when a factor is enrolled", async () => {
    server.use(http.post("*/api/core/auth/login", () => HttpResponse.json(okBody({ mfaRequired: true, mustChangePassword: true }))));
    renderWithProviders(<LoginForm next="/admin/users" />);
    await fill();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login/mfa?next=%2Fadmin%2Fusers"));
  });

  it("shows one generic message for bad credentials, including locked accounts", async () => {
    server.use(
      http.post("*/api/core/auth/login", () =>
        HttpResponse.json({ error: { code: "invalid_credentials", message: "Invalid credentials" } }, { status: 401 }),
      ),
    );
    renderWithProviders(<LoginForm />);
    await fill();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Identifiants incorrects");
    expect(alert).toHaveTextContent("verrouillé");
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Se connecter" })).toBeEnabled();
  });

  it("explains the rate limit with the delay given by the server", async () => {
    server.use(
      http.post("*/api/core/auth/login", () =>
        HttpResponse.json(
          { error: { code: "rate_limited", message: "Too many attempts" } },
          { status: 429, headers: { "Retry-After": "240" } },
        ),
      ),
    );
    renderWithProviders(<LoginForm />);
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("Réessayez dans 4 minutes");
  });

  it("reports an unreachable server", async () => {
    server.use(http.post("*/api/core/auth/login", () => HttpResponse.error()));
    renderWithProviders(<LoginForm />);
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("injoignable");
  });

  it("validates the fields before calling the API", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LoginForm />);
    await user.click(screen.getByRole("button", { name: "Se connecter" }));
    expect(await screen.findByText("Saisissez une adresse électronique valide.")).toBeInTheDocument();
    expect(screen.getByText("Saisissez votre mot de passe.")).toBeInTheDocument();
    expect(screen.getByLabelText("Adresse électronique")).toHaveAttribute("aria-invalid", "true");
  });

  it("tells the user why they were sent back to the login page", () => {
    renderWithProviders(<LoginForm reason="expired" />);
    expect(screen.getByText("Votre session a expiré. Reconnectez-vous pour continuer.")).toBeInTheDocument();
  });

  it("renders in English when asked to", () => {
    renderWithProviders(<LoginForm />, { locale: "en" });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("shows the subtitle, placeholders and links without any reset flow", () => {
    renderWithProviders(<LoginForm />);
    expect(screen.getByRole("heading", { level: 1, name: "Connexion" })).toBeInTheDocument();
    expect(screen.getByText(/Accès réservé aux utilisateurs autorisés/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("votre@email.org")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Mot de passe oublié ?" })).toHaveAttribute("href", "/login/info/forgot-password");
    expect(screen.getByRole("link", { name: /Besoin d'un accès/ })).toHaveAttribute("href", "/login/info/request-access");
  });

  it("reveals and hides the password on request", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LoginForm />);
    const field = screen.getByLabelText("Mot de passe");
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Afficher le mot de passe" }));
    expect(field).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Masquer le mot de passe" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("keeps the password-change redirect safe for the next parameter", async () => {
    server.use(http.post("*/api/core/auth/login", () => HttpResponse.json(okBody({ mustChangePassword: true }))));
    renderWithProviders(<LoginForm next="/admin/users" />);
    await fill();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/change-password?next=%2Fadmin%2Fusers"));
  });
});
