import { cache } from "react";
import { cookies, headers } from "next/headers";
import { authenticateSession, getDb } from "@mdp/db";
import { PATH_HEADER, SESSION_COOKIE } from "../lib/constants";
import type { GuardSession } from "../guard-rules";


export interface ServerSession {
  session: GuardSession | null;
  hadCookie: boolean;
}

/**
 * Resolves the session cookie against the database (opaque token, idle and absolute timeouts).
 * Called by layouts and pages, never trusted from the browser.
 */
export const getServerSession = cache(async (): Promise<ServerSession> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return { session: null, hadCookie: false };
  const found = await authenticateSession(getDb(), token);
  if (!found) return { session: null, hadCookie: true };
  return {
    hadCookie: true,
    session: {
      mfaVerified: found.mfaVerified,
      mfaObligation: found.mfaObligation,
      expiresAt: found.expiresAt,
      user: {
        id: found.user.id,
        countryId: found.user.countryId,
        status: found.user.status,
        memberships: found.user.memberships,
        email: found.user.email,
        name: found.user.name,
        locale: found.user.locale,
        mustChangePassword: found.user.mustChangePassword,
        mfaEnabled: found.user.mfaEnabled,
      },
    },
  };
});

export async function currentPath(): Promise<string | undefined> {
  return (await headers()).get(PATH_HEADER) ?? undefined;
}
