import { eq } from "drizzle-orm";
import type { AuthUser, Membership, Role } from "@mdp/shared";
import type { Executor } from "./client";
import { countries, memberships, users, type UserRow } from "./schema";
import type { AuditActor } from "./audit";

/** Authenticated user as seen by the services: identity plus the grants used by can(). */
export interface SessionUser extends AuthUser {
  email: string;
  name: string;
  locale: string;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
}

/** Who is calling, from where. Every mutating service takes one (audit actor, IP, correlation id). */
export interface RequestContext {
  actor: SessionUser;
  ip?: string | null;
  requestId?: string | null;
}

export function auditActor(user: SessionUser): AuditActor {
  return { id: user.id, email: user.email };
}

export async function loadSessionUser(db: Executor, userId: string): Promise<SessionUser | null> {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  if (!row) return null;
  return toSessionUser(db, row);
}

export async function toSessionUser(db: Executor, row: UserRow): Promise<SessionUser> {
  const grants = await db
    .select({ projectId: memberships.projectId, role: memberships.role })
    .from(memberships)
    .where(eq(memberships.userId, row.id));
  const list: Membership[] = grants.map((g) => ({ projectId: g.projectId, role: g.role as Role }));
  return {
    id: row.id,
    countryId: row.countryId,
    status: row.status as SessionUser["status"],
    memberships: list,
    email: row.email,
    name: row.name,
    locale: row.locale,
    mustChangePassword: row.mustChangePassword,
    mfaEnabled: row.mfaEnabled,
  };
}

export async function getDefaultCountryId(db: Executor, code: string = process.env.DEFAULT_COUNTRY_CODE ?? "MG"): Promise<string> {
  const [row] = await db.select({ id: countries.id }).from(countries).where(eq(countries.code, code.toUpperCase()));
  if (!row) throw new Error(`Country ${code} is not present in the database`);
  return row.id;
}

/** Shape returned to the client for the signed-in user. */
export function sessionUserView(u: SessionUser) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    locale: u.locale,
    countryId: u.countryId,
    mustChangePassword: u.mustChangePassword,
    mfaEnabled: u.mfaEnabled,
    memberships: u.memberships,
  };
}
