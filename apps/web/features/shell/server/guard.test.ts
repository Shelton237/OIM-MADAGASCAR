import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerSession } from "./session";
import { ADMIN, ANALYST } from "@/test-utils/users";

const redirect = vi.fn((to: string) => {
  throw new Error(`REDIRECT:${to}`);
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

let current: ServerSession = { session: null, hadCookie: false };
vi.mock("./session", () => ({
  getServerSession: async () => current,
  currentPath: async () => "/admin/users",
}));

const { guard } = await import("./guard");

const live = (user = ADMIN): ServerSession => ({
  hadCookie: true,
  session: { user, mfaVerified: true, mfaObligation: { status: "none" }, expiresAt: new Date(Date.now() + 60_000) },
});

describe("server route guard", () => {
  beforeEach(() => {
    redirect.mockClear();
  });

  it("redirects anonymous requests to the login page", async () => {
    current = { session: null, hadCookie: false };
    await expect(guard()).rejects.toThrow("REDIRECT:/login?next=%2Fadmin%2Fusers");
  });

  it("redirects a stale cookie with the expiry reason", async () => {
    current = { session: null, hadCookie: true };
    await expect(guard()).rejects.toThrow("REDIRECT:/login?reason=expired&next=%2Fadmin%2Fusers");
  });

  it("returns the session for a permitted caller", async () => {
    current = live(ADMIN);
    const result = await guard({ permission: "user:manage" });
    expect(result.forbidden).toBe(false);
    expect(result.session.user.email).toBe(ADMIN.email);
  });

  it("reports a forbidden caller instead of rendering the page", async () => {
    current = live(ANALYST);
    const result = await guard({ permission: "user:manage" });
    expect(result.forbidden).toBe(true);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("forces the password change before the page", async () => {
    current = live({ ...ADMIN, mustChangePassword: true });
    await expect(guard()).rejects.toThrow("REDIRECT:/change-password");
  });
});
