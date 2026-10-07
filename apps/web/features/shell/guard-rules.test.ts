import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { evaluateAccess, type GuardSession } from "./guard-rules";
import { handleRequest, isPublicPath } from "./proxy-logic";
import { ADMIN, ANALYST } from "@/test-utils/users";

const session = (user = ADMIN, extra: Partial<GuardSession> = {}): GuardSession => ({
  user,
  mfaVerified: true,
  expiresAt: new Date(Date.now() + 60_000),
  ...extra,
});

describe("evaluateAccess", () => {
  it("sends anonymous callers to the login page and keeps the destination", () => {
    expect(evaluateAccess(null, {}, { path: "/admin/users" })).toEqual({
      kind: "redirect",
      to: "/login?next=%2Fadmin%2Fusers",
    });
  });

  it("flags an expired cookie so the login page can say so", () => {
    expect(evaluateAccess(null, {}, { path: "/admin", hadCookie: true })).toEqual({
      kind: "redirect",
      to: "/login?reason=expired&next=%2Fadmin",
    });
    expect(evaluateAccess(null, {}, { hadCookie: true })).toEqual({ kind: "redirect", to: "/login?reason=expired" });
  });

  it("requires a mandatory password change before anything else", () => {
    const user = { ...ADMIN, mustChangePassword: true };
    expect(evaluateAccess(session(user), {}, { path: "/admin" })).toEqual({
      kind: "redirect",
      to: "/change-password?next=%2Fadmin",
    });
    expect(evaluateAccess(session(user), { allowPasswordChangePending: true })).toEqual({ kind: "ok" });
  });

  it("does not let a session with a pending second factor through", () => {
    expect(evaluateAccess(session(ADMIN, { mfaVerified: false }), {})).toEqual({ kind: "redirect", to: "/login?reason=mfa" });
  });

  it("applies the same permission matrix as the API", () => {
    expect(evaluateAccess(session(ADMIN), { permission: "user:manage" })).toEqual({ kind: "ok" });
    expect(evaluateAccess(session(ANALYST), { permission: "user:manage" })).toEqual({ kind: "forbidden" });
    expect(evaluateAccess(session({ ...ADMIN, status: "disabled" }), { permission: "user:manage" })).toEqual({ kind: "forbidden" });
  });
});

describe("proxy", () => {
  it("lets the login page through without a session", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/admin")).toBe(false);
    const res = handleRequest(new NextRequest("http://localhost:3000/login"));
    expect(res.status).toBe(200);
  });

  it("redirects pages to the login page when there is no session cookie", () => {
    const res = handleRequest(new NextRequest("http://localhost:3000/admin/users?x=1"));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location") as string);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/admin/users?x=1");
  });

  it("lets a request with a session cookie continue to the server-side check", () => {
    const req = new NextRequest("http://localhost:3000/admin", { headers: { cookie: "mdp_session=abc" } });
    expect(handleRequest(req).status).toBe(200);
  });

  it("overwrites a forged path header", () => {
    const req = new NextRequest("http://localhost:3000/admin", {
      headers: { cookie: "mdp_session=abc", "x-mdp-path": "/forged" },
    });
    const res = handleRequest(req);
    expect(res.headers.get("x-middleware-request-x-mdp-path")).toBe("/admin");
  });
});
