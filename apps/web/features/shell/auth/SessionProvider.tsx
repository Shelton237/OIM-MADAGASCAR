"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { can, type Action, type ProjectRef } from "@mdp/shared";
import { MFA_CHALLENGE_PATH, MFA_ENROLMENT_PATH } from "../guard-rules";
import { apiFetch, setAuthHandler } from "../lib/api";
import type { ClientUser } from "../types";

interface SessionValue {
  user: ClientUser;
  expiresAt: string;
}

const SessionContext = createContext<SessionValue | null>(null);

const MAX_TIMER = 2_000_000_000;

function redirectTo(path: string): void {
  window.location.assign(path);
}

/** Where to send the browser when the server says the session has ended. */
export function loginUrl(reason: "expired" | "signed_out"): string {
  const here = `${window.location.pathname}${window.location.search}`;
  const base = `/login?reason=${reason}`;
  return here === "/" || here.startsWith("/login") ? base : `${base}&next=${encodeURIComponent(here)}`;
}

/**
 * Holds the signed-in user for client components and watches the session:
 * any API answer "unauthenticated" ends the session on screen, and a timer re-checks the session when the idle
 * deadline is reached (R-AC-5). Display only; the server decides on every request.
 */
export function SessionProvider({ user, expiresAt, children }: SessionValue & { children: ReactNode }) {
  useEffect(() => {
    setAuthHandler((event) => {
      if (event === "expired") redirectTo(loginUrl("expired"));
      else if (event === "mfa_required") redirectTo(MFA_CHALLENGE_PATH);
      else if (event === "mfa_enrolment_required") redirectTo(`${MFA_ENROLMENT_PATH}?required=1`);
      else redirectTo("/change-password");
    });
    return () => setAuthHandler(null);
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const schedule = (deadline: string) => {
      const wait = Math.min(Math.max(new Date(deadline).getTime() - Date.now() + 1000, 1000), MAX_TIMER);
      timer = window.setTimeout(async () => {
        try {
          const me = await apiFetch<{ expiresAt: string }>("/auth/me");
          if (!cancelled) schedule(me.expiresAt);
        } catch {
          // A 401 is handled by the auth handler (redirect); other failures retry in a minute.
          if (!cancelled) schedule(new Date(Date.now() + 59_000).toISOString());
        }
      }, wait);
    };
    schedule(expiresAt);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [expiresAt]);

  const value = useMemo(() => ({ user, expiresAt }), [user, expiresAt]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}

/** Interface hint only: hides or disables controls. The API enforces the same rule (R-NF-11). */
export function useCan(action: Action, project?: ProjectRef | null): boolean {
  return can(useSession().user, action, project);
}
