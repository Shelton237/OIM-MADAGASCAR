import { redirect } from "next/navigation";
import { evaluateAccess, type AccessRule, type GuardSession } from "../guard-rules";
import { currentPath, getServerSession } from "./session";

export type GuardResult = { session: GuardSession; forbidden: false } | { session: GuardSession; forbidden: true };

/**
 * Server-side route guard for layouts and pages. Redirects anonymous callers to the login page,
 * callers who must change their password to the change page, and reports missing permissions.
 */
export async function guard(rule: AccessRule = {}): Promise<GuardResult> {
  const { session, hadCookie } = await getServerSession();
  const decision = evaluateAccess(session, rule, { path: await currentPath(), hadCookie });
  if (decision.kind === "redirect") redirect(decision.to);
  // A redirect above never returns, so a session exists here.
  return { session: session as GuardSession, forbidden: decision.kind === "forbidden" };
}
