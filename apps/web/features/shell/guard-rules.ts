import { can, type Action } from "@mdp/shared";
import { canAnyOf } from "./lib/access";
import type { ClientUser } from "./types";

/** What the server knows about the caller once the session cookie has been checked against the database. */
export interface GuardSession {
  user: ClientUser;
  mfaVerified: boolean;
  expiresAt: Date;
}

export interface AccessRule {
  /** The password-change page itself must be reachable while a change is pending. */
  allowPasswordChangePending?: boolean;
  /** Global permission required (checked with can(), the same function the API uses). */
  permission?: Action;
  /** Alternative: at least one of these actions, globally or on some project (interface routing only). */
  anyOf?: readonly Action[];
}

export interface AccessContext {
  path?: string;
  /** A session cookie was sent but did not resolve to a live session. */
  hadCookie?: boolean;
}

export type AccessDecision = { kind: "ok" } | { kind: "redirect"; to: string } | { kind: "forbidden" };

function withNext(base: string, path?: string): string {
  if (!path || path === "/") return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}next=${encodeURIComponent(path)}`;
}

/**
 * Pure routing decision, shared by every protected layout. It only improves navigation:
 * the API enforces the same rules on every request (R-NF-11).
 */
export function evaluateAccess(session: GuardSession | null, rule: AccessRule, ctx: AccessContext = {}): AccessDecision {
  if (!session) {
    return { kind: "redirect", to: withNext(ctx.hadCookie ? "/login?reason=expired" : "/login", ctx.path) };
  }
  if (!session.mfaVerified) return { kind: "redirect", to: "/login?reason=mfa" };
  if (session.user.mustChangePassword && !rule.allowPasswordChangePending) {
    return { kind: "redirect", to: withNext("/change-password", ctx.path) };
  }
  if (rule.permission && !can(session.user, rule.permission)) return { kind: "forbidden" };
  if (rule.anyOf && !canAnyOf(session.user, rule.anyOf)) return { kind: "forbidden" };
  return { kind: "ok" };
}
