import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { evaluateAccess, type GuardSession } from "./guard-rules";
import { handleRequest, isPublicPath } from "./proxy-logic";
import { ADMIN, ANALYST } from "@/test-utils/users";

const session = (user = ADMIN, extra: Partial<GuardSession> = {}): GuardSession => ({
  user,
  mfaVerified: true,
  mfaObligation: { status: "none" },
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
    expect(evaluateAccess(session(ADMIN, { mfaVerified: false }), {}, { path: "/admin" })).toEqual({
      kind: "redirect",
      to: "/login/mfa?next=%2Fadmin",
    });
  });

  it("sends a user whose role requires a factor to the enrolment once the grace period is over", () => {
    const graceEndsAt = new Date(Date.now() - 1000);
    const blocked = session(ADMIN, { mfaObligation: { status: "blocked", graceEndsAt } });
    expect(evaluateAccess(blocked, {}, { path: "/admin" })).toEqual({ kind: "redirect", to: "/account/security?required=1" });
    expect(evaluateAccess(blocked, { allowMfaEnrolmentPending: true })).toEqual({ kind: "ok" });
    // During the grace period nothing is blocked (a banner invites the user to enrol).
    const grace = session(ADMIN, { mfaObligation: { status: "grace", graceEndsAt: new Date(Date.now() + 86_400_000) } });
    expect(evaluateAccess(grace, {})).toEqual({ kind: "ok" });
    // A pending password change comes first.
    expect(evaluateAccess(session({ ...ADMIN, mustChangePassword: true }, { mfaObligation: { status: "blocked", graceEndsAt } }), {}).kind).toBe("redirect");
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

  it("sets an enforced Content-Security-Policy with a fresh nonce on every page response (ADR-0026)", () => {
    const first = handleRequest(new NextRequest("http://localhost:3000/login"));
    const second = handleRequest(new NextRequest("http://localhost:3000/login"));
    const csp = first.headers.get("content-security-policy");
    expect(csp).toBeTruthy();
    const nonce = /'nonce-([^']+)'/.exec(csp as string)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("report-uri /api/core/csp-report");
    expect(first.headers.get("reporting-endpoints")).toBe('csp="/api/core/csp-report"');
    // The stricter report-only policy is sent alongside.
    expect(first.headers.get("content-security-policy-report-only")).toMatch(/style-src 'self' 'nonce-/);
    // Next.js reads the nonce from the forwarded request headers (and the layout can read x-nonce).
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(first.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    // A new nonce per request.
    expect(/'nonce-([^']+)'/.exec(second.headers.get("content-security-policy") as string)?.[1]).not.toBe(nonce);
  });

  it("overwrites CSP and nonce headers sent by the client", () => {
    const req = new NextRequest("http://localhost:3000/login", {
      headers: { "x-nonce": "forged", "content-security-policy": "script-src 'nonce-forged'", "content-security-policy-report-only": "x" },
    });
    const res = handleRequest(req);
    expect(res.headers.get("x-middleware-request-x-nonce")).not.toBe("forged");
    expect(res.headers.get("x-middleware-request-content-security-policy")).not.toContain("forged");
    expect(res.headers.get("x-middleware-request-content-security-policy-report-only")).not.toBe("x");
  });

  it("falls back to report-only when asked (CSP_REPORT_ONLY=true), still with a nonce", () => {
    const res = handleRequest(new NextRequest("http://localhost:3000/login"), { cspReportOnly: true });
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("content-security-policy-report-only")).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBeNull();
    expect(res.headers.get("x-middleware-request-content-security-policy-report-only")).toContain("'nonce-");
  });

  it("also sends the policy on the redirect to the login page", () => {
    const res = handleRequest(new NextRequest("http://localhost:3000/admin"));
    expect(res.status).toBe(307);
    expect(res.headers.get("content-security-policy")).toContain("'strict-dynamic'");
  });
});
