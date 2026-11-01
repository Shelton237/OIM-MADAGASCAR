import { can, type Action, type MfaObligation } from "@mdp/shared";
import { canAnyOf } from "./lib/access";
import type { ClientUser } from "./types";

/** What the server knows about the caller once the session cookie has been checked against the database. */
export interface GuardSession {
  user: ClientUser;
  mfaVerified: boolean;
  /** Obligation to enrol a second factor (ADR-0028); "blocked" only lets the security page through. */
  mfaObligation: MfaObligation;
  expiresAt: Date;
}

/** Where the second-factor challenge and the enrolment live (also used by the API client on 403 answers). */
export const MFA_CHALLENGE_PATH = "/login/mfa";
export const MFA_ENROLMENT_PATH = "/account/security";

export interface AccessRule {
  /** The password-change page itself must be reachable while a change is pending. */
  allowPasswordChangePending?: boolean;
  /** The security page itself must be reachable once the enrolment grace period is over. */
  allowMfaEnrolmentPending?: boolean;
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
  if (!session.mfaVerified) return { kind: "redirect", to: withNext(MFA_CHALLENGE_PATH, ctx.path) };
  if (session.user.mustChangePassword && !rule.allowPasswordChangePending) {
    return { kind: "redirect", to: withNext("/change-password", ctx.path) };
  }
  if (session.mfaObligation.status === "blocked" && !rule.allowMfaEnrolmentPending) {
    return { kind: "redirect", to: `${MFA_ENROLMENT_PATH}?required=1` };
  }
  if (rule.permission && !can(session.user, rule.permission)) return { kind: "forbidden" };
  if (rule.anyOf && !canAnyOf(session.user, rule.anyOf)) return { kind: "forbidden" };
  return { kind: "ok" };
}
