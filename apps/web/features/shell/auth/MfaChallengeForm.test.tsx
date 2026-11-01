import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { server } from "@/test-utils/server";
import { MfaChallengeForm } from "./MfaChallengeForm";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  usePathname: () => "/login/mfa",
}));

const ok = (overrides: Record<string, unknown> = {}) => ({
  ok: true,
  expiresAt: new Date(Date.now() + 1000 * 60 * 30).toISOString(),
  usedRecoveryCode: false,
  recoveryCodesRemaining: null,
  mustChangePassword: false,
  ...overrides,
});

describe("MfaChallengeForm", () => {
  beforeEach(() => {
    replace.mockClear();
    refresh.mockClear();
  });

  it("sends the code with the remember-device choice and goes to the requested page", async () => {
    let received: unknown;
    server.use(
      http.post("*/api/core/auth/mfa/verify", async ({ request }) => {
        received = await request.json();
        return HttpResponse.json(ok());
      }),
    );
    renderWithProviders(<MfaChallengeForm next="/admin/users" />);
    const user = userEvent.setup();
    const input = screen.getByLabelText("Code de vérification");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("inputmode", "numeric");
    await user.type(input, "123 456");
    await user.click(screen.getByLabelText("Se souvenir de cet appareil pendant 30 jours"));
    await user.click(screen.getByRole("button", { name: "Vérifier" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/admin/users"));
    expect(received).toEqual({ code: "123 456", rememberDevice: true });
    expect(refresh).toHaveBeenCalled();
  });

  it("announces a wrong code and clears the field", async () => {
    server.use(http.post("*/api/core/auth/mfa/verify", () => HttpResponse.json({ error: { code: "invalid_mfa_code", message: "no" } }, { status: 401 })));
    renderWithProviders(<MfaChallengeForm />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Code de vérification"), "000000");
    await user.click(screen.getByRole("button", { name: "Vérifier" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Code incorrect");
    expect(screen.getByLabelText("Code de vérification")).toHaveValue("");
    expect(replace).not.toHaveBeenCalled();
  });

  it("switches to a recovery code and forwards to the password change when it is pending", async () => {
    let received: unknown;
    server.use(
      http.post("*/api/core/auth/mfa/verify", async ({ request }) => {
        received = await request.json();
        return HttpResponse.json(ok({ usedRecoveryCode: true, recoveryCodesRemaining: 9, mustChangePassword: true }));
      }),
    );
    renderWithProviders(<MfaChallengeForm />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Utiliser un code de récupération" }));
    await user.type(screen.getByLabelText("Code de récupération"), "abcde-fghjk");
    await user.click(screen.getByRole("button", { name: "Vérifier" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/change-password"));
    expect(received).toEqual({ recoveryCode: "abcde-fghjk", rememberDevice: false });
  });
});
