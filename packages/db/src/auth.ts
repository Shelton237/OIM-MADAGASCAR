import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { checkPassword, type AuthPolicy } from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db } from "./client";
import { getDefaultCountryId, toSessionUser, type SessionUser } from "./context";
import { ServiceError } from "./errors";
import { burnVerification, hashPassword, hashToken, newSessionToken, verifyPassword } from "./passwords";
import { hitRateLimit } from "./ratelimit";
import { sessions, users, type UserRow } from "./schema";
import { getAuthPolicy } from "./settings";

/**
 * Local authentication. Sessions are opaque random tokens stored hashed in PostgreSQL, which keeps the
 * web tier stateless and lets an OIDC / SAML callback create the very same session row later (R-AC-4):
 * only the "verify credentials" step differs, everything after it is provider independent.
 */

export interface LoginMeta {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface LoginOptions {
  rateLimitMax: number;
  rateLimitWindowSeconds: number;
}

export interface LoginResult {
  token: string;
  expiresAt: Date;
  user: SessionUser;
  mustChangePassword: boolean;
  /** True when a second factor is enrolled and still has to be verified (MFA-ready, not implemented). */
  mfaRequired: boolean;
}

const GENERIC_FAILURE = "Invalid e-mail or password";

export async function login(
  db: Db,
  input: { email: string; password: string },
  opts: LoginOptions,
  meta: LoginMeta = {},
): Promise<LoginResult> {
  const email = input.email.trim().toLowerCase();

  // Rate limit first: per source IP and per account, shared across containers (R-NF-12).
  const buckets = [`login:acct:${email}`, ...(meta.ip ? [`login:ip:${meta.ip}`] : [])];
  let blocked: number | undefined;
  for (const b of buckets) {
    const r = await hitRateLimit(db, b, opts.rateLimitMax, opts.rateLimitWindowSeconds);
    if (!r.allowed) blocked = Math.max(blocked ?? 0, r.retryAfterSeconds);
  }
  if (blocked !== undefined) {
    throw new ServiceError("rate_limited", "Too many attempts, try again later", { retryAfterSeconds: blocked }, {
      "Retry-After": String(blocked),
    });
  }

  const [row] = await db.select().from(users).where(eq(users.email, email));
  const policy = await getAuthPolicy(db, row?.countryId ?? (await getDefaultCountryId(db)));

  if (!row || row.authProvider !== "local" || !row.passwordHash) {
    await burnVerification(input.password);
    throw new ServiceError("invalid_credentials", GENERIC_FAILURE);
  }

  const audit = (action: string, next: unknown) =>
    recordAudit(db, {
      actor: { id: row.id, email: row.email },
      countryId: row.countryId,
      action,
      entityType: "user",
      entityId: row.id,
      next,
      ip: meta.ip,
      requestId: meta.requestId,
    });

  const now = new Date();
  if (row.status !== "active") {
    await burnVerification(input.password);
    await audit("auth.login_failed", { reason: "disabled" });
    throw new ServiceError("invalid_credentials", GENERIC_FAILURE);
  }
  if (row.lockedUntil && row.lockedUntil > now) {
    // No password check while locked, so a correct guess does not reveal anything either.
    await burnVerification(input.password);
    await audit("auth.login_failed", { reason: "locked" });
    throw new ServiceError("invalid_credentials", GENERIC_FAILURE);
  }

  if (!(await verifyPassword(row.passwordHash, input.password))) {
    const res = await db.execute<{ failed_login_count: number; locked_until: Date | null; newly_locked: boolean }>(sql`
      UPDATE users SET
        failed_login_count = CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_login_count + 1 END,
        locked_until = CASE
          WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_login_count + 1 END) >= ${policy.lockoutThreshold}
          THEN now() + make_interval(mins => ${policy.lockoutMinutes}::int)
          ELSE CASE WHEN locked_until <= now() THEN NULL ELSE locked_until END END,
        updated_at = now()
      WHERE id = ${row.id}
      RETURNING failed_login_count, locked_until,
        (failed_login_count >= ${policy.lockoutThreshold}) AS newly_locked
    `);
    const upd = res.rows[0];
    await audit("auth.login_failed", { reason: "bad_password", failedLoginCount: upd?.failed_login_count });
    if (upd?.newly_locked) {
      await audit("auth.account_locked", { lockedUntil: upd.locked_until, lockoutMinutes: policy.lockoutMinutes });
    }
    throw new ServiceError("invalid_credentials", GENERIC_FAILURE);
  }

  // Success.
  const expired = isPasswordExpired(row, policy);
  const mustChange = row.mustChangePassword || expired;
  const [updated] = await db
    .update(users)
    .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: now, mustChangePassword: mustChange, updatedAt: now })
    .where(eq(users.id, row.id))
    .returning();
  const { token, tokenHash } = newSessionToken();
  const absolute = new Date(now.getTime() + policy.sessionAbsoluteHours * 3_600_000);
  const idle = new Date(now.getTime() + policy.sessionIdleMinutes * 60_000);
  const expiresAt = idle < absolute ? idle : absolute;
  const mfaPending = updated!.mfaEnabled;
  await db.insert(sessions).values({
    userId: row.id,
    tokenHash,
    expiresAt,
    absoluteExpiresAt: absolute,
    mfaVerifiedAt: mfaPending ? null : now,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  await audit("auth.login", { mfaPending, mustChangePassword: mustChange });
  return {
    token,
    expiresAt,
    user: await toSessionUser(db, updated as UserRow),
    mustChangePassword: mustChange,
    mfaRequired: mfaPending,
  };
}

function isPasswordExpired(u: UserRow, policy: AuthPolicy): boolean {
  if (!policy.passwordMaxAgeDays || !u.passwordChangedAt) return false;
  return Date.now() - u.passwordChangedAt.getTime() > policy.passwordMaxAgeDays * 86_400_000;
}

export interface AuthenticatedSession {
  sessionId: string;
  user: SessionUser;
  mfaVerified: boolean;
  expiresAt: Date;
}

/** Resolves a session cookie value to a user, enforcing idle and absolute timeouts (R-AC-5). Returns null when invalid. */
export async function authenticateSession(db: Db, token: string): Promise<AuthenticatedSession | null> {
  if (!token || token.length > 200) return null;
  const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  const now = new Date();
  if (!s || s.revokedAt || s.expiresAt <= now || s.absoluteExpiresAt <= now) return null;
  const [u] = await db.select().from(users).where(eq(users.id, s.userId));
  if (!u || u.status !== "active") return null;

  let expiresAt = s.expiresAt;
  // Slide the idle window at most once a minute to limit write load.
  if (now.getTime() - s.lastSeenAt.getTime() > 60_000) {
    const policy = await getAuthPolicy(db, u.countryId);
    const idle = new Date(now.getTime() + policy.sessionIdleMinutes * 60_000);
    expiresAt = idle < s.absoluteExpiresAt ? idle : s.absoluteExpiresAt;
    await db.update(sessions).set({ lastSeenAt: now, expiresAt }).where(eq(sessions.id, s.id));
  }
  return {
    sessionId: s.id,
    user: await toSessionUser(db, u),
    mfaVerified: !u.mfaEnabled || s.mfaVerifiedAt !== null,
    expiresAt,
  };
}

export async function logout(db: Db, session: AuthenticatedSession, meta: LoginMeta = {}): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, session.sessionId));
  await recordAudit(db, {
    actor: { id: session.user.id, email: session.user.email },
    countryId: session.user.countryId,
    action: "auth.logout",
    entityType: "user",
    entityId: session.user.id,
    ip: meta.ip,
    requestId: meta.requestId,
  });
}

export async function changeOwnPassword(
  db: Db,
  session: AuthenticatedSession,
  input: { currentPassword: string; newPassword: string },
  meta: LoginMeta = {},
): Promise<void> {
  const [row] = await db.select().from(users).where(eq(users.id, session.user.id));
  if (!row || !row.passwordHash) throw new ServiceError("conflict", "Password is managed by the identity provider");
  if (!(await verifyPassword(row.passwordHash, input.currentPassword))) {
    throw new ServiceError("invalid_credentials", "Current password is incorrect");
  }
  const policy = await getAuthPolicy(db, row.countryId);
  const issues = checkPassword(input.newPassword, policy, { email: row.email });
  if (input.newPassword === input.currentPassword) issues.push("too_short");
  if (issues.length) throw new ServiceError("weak_password", "Password does not satisfy the policy", { issues });
  const passwordHash = await hashPassword(input.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, passwordChangedAt: new Date(), mustChangePassword: false, updatedAt: new Date() })
      .where(eq(users.id, row.id));
    await tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, row.id), ne(sessions.id, session.sessionId), isNull(sessions.revokedAt)));
    await recordAudit(tx, {
      actor: { id: row.id, email: row.email },
      countryId: row.countryId,
      action: "auth.password_change",
      entityType: "user",
      entityId: row.id,
      previous: { mustChangePassword: row.mustChangePassword },
      next: { mustChangePassword: false, otherSessionsRevoked: true },
      ip: meta.ip,
      requestId: meta.requestId,
    });
  });
}

/** MFA is intentionally not implemented: the schema and the session gate are ready, the factor is not. */
export function verifyMfa(): never {
  throw new ServiceError("not_implemented", "Multi-factor authentication is not available yet");
}
