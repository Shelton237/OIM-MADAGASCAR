import { and, asc, count, eq, exists, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import {
  can,
  checkPassword,
  type CreateUserInput,
  type GrantMembershipInput,
  type Role,
  type UpdateUserInput,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, getDefaultCountryId, type RequestContext } from "./context";
import { isUniqueViolation, ServiceError } from "./errors";
import { generatePassword, hashPassword } from "./passwords";
import { memberships, projects, sessions, users, type MembershipRow, type UserRow } from "./schema";
import { getAuthPolicy } from "./settings";

/** Public representation of a user: never includes the password hash or the MFA secret. */
export interface UserView {
  id: string;
  countryId: string;
  email: string;
  name: string;
  locale: string;
  status: string;
  authProvider: string;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  /** Start of the grace period of a role that requires a second factor; null when not started or not applicable. */
  mfaGraceStartedAt: Date | null;
  lastLoginAt: Date | null;
  lockedUntil: Date | null;
  failedLoginCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MembershipView {
  id: string;
  userId: string;
  projectId: string | null;
  role: Role;
  grantedBy: string | null;
  createdAt: Date;
}

export function userView(u: UserRow): UserView {
  return {
    id: u.id,
    countryId: u.countryId,
    email: u.email,
    name: u.name,
    locale: u.locale,
    status: u.status,
    authProvider: u.authProvider,
    mustChangePassword: u.mustChangePassword,
    mfaEnabled: u.mfaEnabled,
    mfaGraceStartedAt: u.mfaGraceStartedAt,
    lastLoginAt: u.lastLoginAt,
    lockedUntil: u.lockedUntil,
    failedLoginCount: u.failedLoginCount,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function membershipView(m: MembershipRow): MembershipView {
  return {
    id: m.id,
    userId: m.userId,
    projectId: m.projectId,
    role: m.role as Role,
    grantedBy: m.grantedBy,
    createdAt: m.createdAt,
  };
}

function requireUserAdmin(ctx: RequestContext): void {
  if (!can(ctx.actor, "user:manage")) throw new ServiceError("forbidden", "Administrator role required");
}

async function fetchUser(db: Executor, id: string): Promise<UserRow> {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  if (!row) throw new ServiceError("not_found", "User not found");
  return row;
}

/** Ensures at least one other active administrator remains. */
async function assertAnotherAdministrator(db: Executor, excludingUserId: string): Promise<void> {
  const [row] = await db
    .select({ n: count() })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.role, "administrator"), eq(users.status, "active"), ne(users.id, excludingUserId)));
  if (!row || row.n === 0) throw new ServiceError("last_administrator", "At least one active administrator must remain");
}

async function isActiveAdministrator(db: Executor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.role, "administrator"), eq(users.status, "active"), eq(users.id, userId)));
  return (row?.n ?? 0) > 0;
}

export async function createUser(
  db: Db,
  ctx: RequestContext,
  input: CreateUserInput,
): Promise<{ user: UserView; generatedPassword?: string }> {
  requireUserAdmin(ctx);
  const countryId = input.countryId ?? (await getDefaultCountryId(db));
  const policy = await getAuthPolicy(db, countryId);
  let password = input.password;
  let generated: string | undefined;
  if (password === undefined) {
    password = generated = generatePassword(policy);
  } else {
    const issues = checkPassword(password, policy, { email: input.email });
    if (issues.length) throw new ServiceError("weak_password", "Password does not satisfy the policy", { issues });
  }
  const passwordHash = await hashPassword(password);
  try {
    const user = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({
          countryId,
          email: input.email,
          name: input.name,
          locale: input.locale,
          passwordHash,
          passwordChangedAt: new Date(),
          mustChangePassword: input.mustChangePassword,
        })
        .returning();
      const view = userView(row as UserRow);
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId,
        action: "user.create",
        entityType: "user",
        entityId: view.id,
        next: view,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return view;
    });
    return generated ? { user, generatedPassword: generated } : { user };
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "A user with this e-mail already exists");
    throw err;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function listUsers(
  db: Executor,
  ctx: RequestContext,
  q: { q?: string; status?: string; projectId?: string; limit?: number; offset?: number } = {},
): Promise<{ items: (UserView & { memberships: MembershipView[] })[]; total: number }> {
  requireUserAdmin(ctx);
  const conds: SQL[] = [];
  if (q.q) {
    const like = `%${escapeLike(q.q)}%`;
    conds.push(or(ilike(users.email, like), ilike(users.name, like)) as SQL);
  }
  if (q.status) conds.push(eq(users.status, q.status));
  if (q.projectId) {
    conds.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(memberships)
          .where(and(eq(memberships.userId, users.id), eq(memberships.projectId, q.projectId))),
      ),
    );
  }
  const where = conds.length ? and(...conds) : undefined;
  const [totalRow] = await db.select({ n: count() }).from(users).where(where);
  const rows = await db
    .select()
    .from(users)
    .where(where)
    .orderBy(asc(users.name), asc(users.id))
    .limit(q.limit ?? 50)
    .offset(q.offset ?? 0);
  const ids = rows.map((r) => r.id);
  const grants = ids.length
    ? await db.select().from(memberships).where(sql`${memberships.userId} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)
    : [];
  return {
    total: totalRow?.n ?? 0,
    items: rows.map((r) => ({ ...userView(r), memberships: grants.filter((g) => g.userId === r.id).map(membershipView) })),
  };
}

export async function getUser(
  db: Executor,
  ctx: RequestContext,
  id: string,
): Promise<UserView & { memberships: MembershipView[] }> {
  if (ctx.actor.id !== id) requireUserAdmin(ctx);
  const row = await fetchUser(db, id);
  const grants = await db.select().from(memberships).where(eq(memberships.userId, id));
  return { ...userView(row), memberships: grants.map(membershipView) };
}

export async function updateUser(db: Db, ctx: RequestContext, id: string, patch: UpdateUserInput): Promise<UserView> {
  requireUserAdmin(ctx);
  try {
    return await db.transaction(async (tx) => {
      const before = await fetchUser(tx, id);
      const { status, ...profile } = patch;
      const statusChange = status !== undefined && status !== before.status ? status : undefined;
      if (statusChange === "disabled") {
        if (id === ctx.actor.id) throw new ServiceError("conflict", "You cannot disable your own account");
        if (await isActiveAdministrator(tx, id)) await assertAnotherAdministrator(tx, id);
      }
      const profileChanges = Object.fromEntries(
        Object.entries(profile).filter(([k, v]) => v !== undefined && (before as Record<string, unknown>)[k] !== v),
      );
      if (!statusChange && Object.keys(profileChanges).length === 0) return userView(before);

      const set: Partial<UserRow> = { ...profileChanges, updatedAt: new Date() };
      if (statusChange) {
        set.status = statusChange;
        if (statusChange === "active") {
          set.failedLoginCount = 0;
          set.lockedUntil = null;
        }
      }
      const [after] = await tx.update(users).set(set).where(eq(users.id, id)).returning();
      const beforeView = userView(before);
      const afterView = userView(after as UserRow);

      if (statusChange === "disabled") {
        await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), sql`${sessions.revokedAt} IS NULL`));
      }
      const common = {
        actor: auditActor(ctx.actor),
        countryId: before.countryId,
        entityType: "user",
        entityId: id,
        ip: ctx.ip,
        requestId: ctx.requestId,
      };
      if (Object.keys(profileChanges).length) {
        const keys = Object.keys(profileChanges) as (keyof UserView)[];
        await recordAudit(tx, {
          ...common,
          action: "user.update",
          previous: Object.fromEntries(keys.map((k) => [k, beforeView[k]])),
          next: Object.fromEntries(keys.map((k) => [k, afterView[k]])),
        });
      }
      if (statusChange) {
        await recordAudit(tx, {
          ...common,
          action: statusChange === "disabled" ? "user.disable" : "user.enable",
          previous: { status: beforeView.status },
          next: { status: afterView.status },
        });
      }
      return afterView;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "A user with this e-mail already exists");
    throw err;
  }
}

export async function resetPassword(
  db: Db,
  ctx: RequestContext,
  id: string,
  opts: { password?: string; mustChangePassword?: boolean } = {},
): Promise<{ generatedPassword?: string }> {
  requireUserAdmin(ctx);
  const target = await fetchUser(db, id);
  if (target.authProvider !== "local") throw new ServiceError("conflict", "Password is managed by the identity provider");
  const policy = await getAuthPolicy(db, target.countryId);
  let password = opts.password;
  let generated: string | undefined;
  if (password === undefined) {
    password = generated = generatePassword(policy);
  } else {
    const issues = checkPassword(password, policy, { email: target.email });
    if (issues.length) throw new ServiceError("weak_password", "Password does not satisfy the policy", { issues });
  }
  const passwordHash = await hashPassword(password);
  const mustChange = opts.mustChangePassword ?? true;
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        passwordHash,
        passwordChangedAt: new Date(),
        mustChangePassword: mustChange,
        failedLoginCount: 0,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id));
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, id), sql`${sessions.revokedAt} IS NULL`));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: target.countryId,
      action: "user.password_reset",
      entityType: "user",
      entityId: id,
      previous: { mustChangePassword: target.mustChangePassword, locked: target.lockedUntil !== null },
      next: { mustChangePassword: mustChange, locked: false, sessionsRevoked: true },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return generated ? { generatedPassword: generated } : {};
}

export async function grantMembership(
  db: Db,
  ctx: RequestContext,
  userId: string,
  input: GrantMembershipInput,
): Promise<MembershipView> {
  let projectCountry: string | null = null;
  if (input.role === "administrator") {
    requireUserAdmin(ctx);
  } else {
    const [project] = await db.select().from(projects).where(eq(projects.id, input.projectId as string));
    // Callers who cannot even read the project get not_found, so ids cannot be probed.
    if (!project || !can(ctx.actor, "project:read", project)) throw new ServiceError("not_found", "Project not found");
    if (!can(ctx.actor, "project:manage_members", project)) throw new ServiceError("forbidden", "Not allowed to manage members");
    projectCountry = project.countryId;
  }
  try {
    return await db.transaction(async (tx) => {
      const target = await fetchUser(tx, userId);
      if (target.status !== "active") throw new ServiceError("conflict", "User is disabled");
      const [row] = await tx
        .insert(memberships)
        .values({ userId, projectId: input.projectId ?? null, role: input.role, grantedBy: ctx.actor.id })
        .returning();
      const view = membershipView(row as MembershipRow);
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId: projectCountry ?? target.countryId,
        projectId: view.projectId,
        action: "membership.grant",
        entityType: "membership",
        entityId: view.id,
        previous: null,
        next: { ...view, userEmail: target.email },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return view;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "This role is already granted");
    throw err;
  }
}

export async function revokeMembership(db: Db, ctx: RequestContext, membershipId: string): Promise<void> {
  const [m] = await db.select().from(memberships).where(eq(memberships.id, membershipId));
  if (!m) throw new ServiceError("not_found", "Membership not found");
  let countryId: string | null = null;
  if (m.projectId === null) {
    requireUserAdmin(ctx);
  } else {
    const [project] = await db.select().from(projects).where(eq(projects.id, m.projectId));
    if (!project || !can(ctx.actor, "project:read", project)) throw new ServiceError("not_found", "Membership not found");
    if (!can(ctx.actor, "project:manage_members", project)) throw new ServiceError("forbidden", "Not allowed to manage members");
    countryId = project.countryId;
  }
  await db.transaction(async (tx) => {
    if (m.role === "administrator") {
      if (m.userId === ctx.actor.id) throw new ServiceError("conflict", "You cannot revoke your own administrator role");
      await assertAnotherAdministrator(tx, m.userId);
    }
    await tx.delete(memberships).where(eq(memberships.id, membershipId));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId,
      projectId: m.projectId,
      action: "membership.revoke",
      entityType: "membership",
      entityId: m.id,
      previous: membershipView(m),
      next: null,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
}

/** Members of a project; requires the right to manage that project's members. */
export async function listProjectMembers(
  db: Executor,
  ctx: RequestContext,
  projectId: string,
): Promise<(MembershipView & { email: string; name: string; status: string })[]> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!project || !can(ctx.actor, "project:read", project)) throw new ServiceError("not_found", "Project not found");
  if (!can(ctx.actor, "project:manage_members", project)) throw new ServiceError("forbidden", "Not allowed");
  const rows = await db
    .select({ m: memberships, email: users.email, name: users.name, status: users.status })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.projectId, projectId))
    .orderBy(asc(users.name));
  return rows.map((r) => ({ ...membershipView(r.m), email: r.email, name: r.name, status: r.status }));
}
