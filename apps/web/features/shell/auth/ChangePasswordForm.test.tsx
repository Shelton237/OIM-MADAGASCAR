import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { ChangePasswordForm } from "./ChangePasswordForm";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh: vi.fn() }) }));

async function submit(current: string, fresh: string, confirm: string) {
  const u = userEvent.setup();
  await u.type(screen.getByLabelText("Mot de passe actuel"), current);
  await u.type(screen.getByLabelText("Nouveau mot de passe"), fresh);
  await u.type(screen.getByLabelText("Confirmer le nouveau mot de passe"), confirm);
  await u.click(screen.getByRole("button", { name: "Changer le mot de passe" }));
}

describe("ChangePasswordForm", () => {
  it("explains why the user is here when the change is mandatory", () => {
    renderWithProviders(<ChangePasswordForm forced />);
    expect(screen.getByText("Vous devez choisir un nouveau mot de passe avant de continuer.")).toBeInTheDocument();
  });

  it("checks the confirmation locally", async () => {
    renderWithProviders(<ChangePasswordForm forced />);
    await submit("old", "NewPassw0rd!", "different");
    expect(await screen.findByText("Les deux mots de passe ne correspondent pas.")).toBeInTheDocument();
  });

  it("lists the policy rules reported by the server", async () => {
    server.use(
      http.post("*/api/core/auth/change-password", () =>
        HttpResponse.json(
          { error: { code: "weak_password", message: "weak", details: { issues: ["too_short", "no_digit"] } } },
          { status: 422 },
        ),
      ),
    );
    renderWithProviders(<ChangePasswordForm forced />);
    await submit("old", "weak", "weak");
    expect(await screen.findByText("Il doit contenir un chiffre.")).toBeInTheDocument();
    expect(screen.getByText("Il est trop court, ou identique à l'ancien.")).toBeInTheDocument();
  });

  it("returns to the requested page after success", async () => {
    server.use(http.post("*/api/core/auth/change-password", () => HttpResponse.json({ ok: true })));
    renderWithProviders(<ChangePasswordForm forced next="/admin" />);
    await submit("old", "NewPassw0rd!", "NewPassw0rd!");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/admin"));
  });
});
