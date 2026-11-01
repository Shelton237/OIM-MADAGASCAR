import { and, count, eq, isNull, ne, sql } from "drizzle-orm";
import {
  MFA_RECOVERY_CODE_COUNT,
  can,
  getServerEnv,
  holdsMfaRequiredRole,
  mfaObligation,
  otpauthUrl,
  parseMfaRequiredRoles,
  type MfaObligation,
  type MfaVerifyInput,
  type Role,
  type RoleHolder,
  type SecondFactorMethod,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { AuthenticatedSession, LoginMeta } from "./auth";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { enqueueNotification } from "./notifications";
import { hashToken, newSessionToken, verifyPassword } from "./passwords";
import { hitRateLimit } from "./ratelimit";
import { mfaRecoveryCodes, sessions, trustedDevices, userMfa, users, type UserRow } from "./schema";
import { keyedHash, openSecret, sealSecret } from "./secrets";
import { getAuthPolicy } from "./settings";
import { generateRecoveryCode, generateTotpSecret, normalizeRecoveryCode, verifyTotp } from "./totp";

/**
 * Second factor services (ADR-0028): enrolment, verification after the password, recovery codes, trusted devices,
 * administrator reset. The factor is TOTP; the session gate (sessions.mfa_verified_at, requireSession) is method
 * independent, and the obligation by role (MFA_REQUIRED_ROLES) is computed by @mdp/shared.
 *
 * Nothing secret ever reaches the audit log: secrets and codes are not part of any `next` value, and
 * sanitizeForAudit drops credential-like keys anyway.
 */

export interface MfaConfig {
  issuer: string;
  requiredRoles: readonly Role[];
  graceDays: number;
  trustedDeviceDays: number;
  rateLimitMax: number;
  rateLimitWindowSeconds: number;
}

/** Configuration read from the environment (nothing hard-coded, R-NF-1); tests pass their own. */
export function mfaConfigFromEnv(): MfaConfig {
  const env = getServerEnv();
  return {
    issuer: env.MFA_ISSUER,
    requiredRoles: parseMfaRequiredRoles(env.MFA_REQUIRED_ROLES),
    graceDays: env.MFA_GRACE_DAYS,
    trustedDeviceDays: env.MFA_TRUSTED_DEVICE_DAYS,
    rateLimitMax: env.LOGIN_RATE_LIMIT_MAX,
    rateLimitWindowSeconds: env.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
  };
}

export function obligationOf(
  user: Pick<UserRow, "mfaEnabled" | "mfaGraceStartedAt"> & RoleHolder,
  config: MfaConfig,
  now = new Date(),
): MfaObligation {
  return mfaObligation({
    user,
    mfaEnabled: user.mfaEnabled,
    graceStartedAt: user.mfaGraceStartedAt,
    requiredRoles: config.requiredRoles,
    graceDays: config.graceDays,
    now,
  });
}

export interface TrustedDeviceView {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  userAgent: string | null;
  /** The device the current request comes from (its cookie). */
  current: boolean;
}

export interface MfaStatusView {
  enabled: boolean;
  method: SecondFactorMethod | null;
  confirmedAt: Date | null;
  /** An enrolment was started and waits for its first code. */
  pendingEnrolment: boolean;
  recoveryCodesRemaining: number;
  trustedDevices: TrustedDeviceView[];
  /** The user holds a role listed in MFA_REQUIRED_ROLES. */
  required: boolean;
  obligation: MfaObligation;
  issuer: string;
}

async function bucketsFor(db: Executor, userId: string, meta: LoginMeta, config: MfaConfig): Promise<void> {
  const buckets = [`mfa:acct:${userId}`, ...(meta.ip ? [`mfa:ip:${meta.ip}`] : [])];
  let blocked: number | undefined;
  for (const b of buckets) {
    const r = await hitRateLimit(db, b, config.rateLimitMax, config.rateLimitWindowSeconds);
    if (!r.allowed) blocked = Math.max(blocked ?? 0, r.retryAfterSeconds);
  }
  if (blocked !== undefined) {
    throw new ServiceError("rate_limited", "Too many attempts, try again later", { retryAfterSeconds: blocked }, { "Retry-After": String(blocked) });
  }
}

async function loadUser(db: Executor, id: string): Promise<UserRow> {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  if (!row) throw new ServiceError("not_found", "User not found");
  return row;
}

function auditOf(session: AuthenticatedSession, meta: LoginMeta) {
  return (tx: Executor, action: string, next?: unknown, previous?: unknown) =>
    recordAudit(tx, {
      actor: auditActor(session.user),
      countryId: session.user.countryId,
      action,
      entityType: "user",
      entityId: session.user.id,
      previous,
      next,
      ip: meta.ip,
      requestId: meta.requestId,
    });
}

async function insertRecoveryCodes(tx: Executor, userId: string): Promise<string[]> {
  await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, userId));
  const codes: string[] = [];
  while (codes.length < MFA_RECOVERY_CODE_COUNT) {
    const c = generateRecoveryCode();
    if (!codes.includes(c)) codes.push(c);
  }
  await tx.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId, codeHash: keyedHash(normalizeRecoveryCode(c)) })));
  return codes;
}

export async function getMfaStatus(
  db: Executor,
  session: AuthenticatedSession,
  opts: { currentDeviceToken?: string | null; config?: MfaConfig } = {},
): Promise<MfaStatusView> {
  const config = opts.config ?? mfaConfigFromEnv();
  const user = await loadUser(db, session.user.id);
  const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, user.id));
  const [remaining] = await db
    .select({ n: count() })
    .from(mfaRecoveryCodes)
    .where(and(eq(mfaRecoveryCodes.userId, user.id), isNull(mfaRecoveryCodes.usedAt)));
  const now = new Date();
  const devices = await db
    .select()
    .from(trustedDevices)
    .where(and(eq(trustedDevices.userId, user.id), isNull(trustedDevices.revokedAt), sql`${trustedDevices.expiresAt} > now()`))
    .orderBy(trustedDevices.createdAt);
  const currentHash = opts.currentDeviceToken ? hashToken(opts.currentDeviceToken) : null;
  return {
    enabled: Boolean(user.mfaEnabled && factor?.confirmedAt),
    method: factor?.confirmedAt ? factor.method : null,
    confirmedAt: factor?.confirmedAt ?? null,
    pendingEnrolment: factor !== undefined && factor.confirmedAt === null,
    recoveryCodesRemaining: user.mfaEnabled ? (remaining?.n ?? 0) : 0,
    trustedDevices: devices.map((d) => ({
      id: d.id,
      createdAt: d.createdAt,
      lastUsedAt: d.lastUsedAt,
      expiresAt: d.expiresAt,
      userAgent: d.userAgent,
      current: currentHash !== null && d.tokenHash === currentHash,
    })),
    required: holdsMfaRequiredRole(session.user, config.requiredRoles),
    obligation: obligationOf({ ...user, memberships: session.user.memberships }, config, now),
    issuer: config.issuer,
  };
}

export interface EnrolmentStart {
  /** Base32 secret, shown once for manual entry. */
  secret: string;
  otpauthUrl: string;
  issuer: string;
  account: string;
}

/** Starts (or restarts) a TOTP enrolment: a new secret, stored sealed, not active until the first valid code. */
export async function beginEnrolment(db: Db, session: AuthenticatedSession, meta: LoginMeta = {}, config: MfaConfig = mfaConfigFromEnv()): Promise<EnrolmentStart> {
  const user = await loadUser(db, session.user.id);
  const [existing] = await db.select().from(userMfa).where(eq(userMfa.userId, user.id));
  if (existing?.confirmedAt) throw new ServiceError("conflict", "A second factor is already enrolled; disable it first");
  const secret = generateTotpSecret();
  const sealed = sealSecret(secret);
  const audit = auditOf(session, meta);
  await db.transaction(async (tx) => {
    await tx
      .insert(userMfa)
      .values({ userId: user.id, method: "totp", secretEncrypted: sealed, confirmedAt: null, lastUsedStep: null })
      .onConflictDoUpdate({
        target: userMfa.userId,
        set: { secretEncrypted: sealed, confirmedAt: null, lastUsedStep: null, method: "totp", updatedAt: new Date() },
      });
    await audit(tx, "auth.mfa_enrolment_started", { method: "totp" });
  });
  return { secret, otpauthUrl: otpauthUrl({ issuer: config.issuer, account: user.email, secretBase32: secret }), issuer: config.issuer, account: user.email };
}

/**
 * Activates the factor with a first valid code. Other sessions are revoked (anyone holding an older session must come
 * back through the new check) and the recovery codes are returned, once.
 */
export async function confirmEnrolment(
  db: Db,
  session: AuthenticatedSession,
  input: { code: string },
  meta: LoginMeta = {},
  config: MfaConfig = mfaConfigFromEnv(),
): Promise<{ recoveryCodes: string[] }> {
  await bucketsFor(db, session.user.id, meta, config);
  const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, session.user.id));
  if (!factor) throw new ServiceError("conflict", "No enrolment in progress");
  if (factor.confirmedAt) throw new ServiceError("conflict", "The second factor is already active");
  const audit = auditOf(session, meta);
  const matched = verifyTotp({ secretBase32: openSecret(factor.secretEncrypted), code: input.code });
  if (matched === null) {
    await audit(db, "auth.mfa_failed", { phase: "enrolment", method: "totp" });
    throw new ServiceError("invalid_mfa_code", "The code is not valid");
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx.update(userMfa).set({ confirmedAt: now, lastUsedStep: matched, updatedAt: now }).where(eq(userMfa.userId, session.user.id));
    await tx.update(users).set({ mfaEnabled: true, mfaGraceStartedAt: null, updatedAt: now }).where(eq(users.id, session.user.id));
    const recoveryCodes = await insertRecoveryCodes(tx, session.user.id);
    await tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(eq(sessions.userId, session.user.id), ne(sessions.id, session.sessionId), isNull(sessions.revokedAt)));
    await tx.update(sessions).set({ mfaVerifiedAt: now }).where(eq(sessions.id, session.sessionId));
    await audit(tx, "auth.mfa_enrolled", { method: "totp", recoveryCodes: recoveryCodes.length, otherSessionsRevoked: true }, { mfaEnabled: false });
    return { recoveryCodes };
  });
}

export interface VerifyResult {
  expiresAt: Date;
  usedRecoveryCode: boolean;
  recoveryCodesRemaining: number | null;
  /** Set when the user asked to remember this device: value of the device cookie, stored hashed. */
  trustedDevice?: { token: string; expiresAt: Date };
}

/** Second step of the sign-in: turns the pending session into a full one. */
export async function verifySecondFactor(
  db: Db,
  session: AuthenticatedSession,
  input: MfaVerifyInput,
  meta: LoginMeta = {},
  config: MfaConfig = mfaConfigFromEnv(),
): Promise<VerifyResult> {
  await bucketsFor(db, session.user.id, meta, config);
  const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, session.user.id));
  if (!factor?.confirmedAt) throw new ServiceError("conflict", "No second factor is enrolled");
  const audit = auditOf(session, meta);
  const now = new Date();

  let matchedStep: number | null = null;
  let recoveryId: string | null = null;
  if (input.code !== undefined) {
    matchedStep = verifyTotp({ secretBase32: openSecret(factor.secretEncrypted), code: input.code, now: now.getTime(), lastUsedStep: factor.lastUsedStep });
    if (matchedStep === null) {
      await audit(db, "auth.mfa_failed", { phase: "login", method: "totp" });
      throw new ServiceError("invalid_mfa_code", "The code is not valid");
    }
  } else {
    const hash = keyedHash(normalizeRecoveryCode(input.recoveryCode ?? ""));
    const [row] = await db
      .select({ id: mfaRecoveryCodes.id })
      .from(mfaRecoveryCodes)
      .where(and(eq(mfaRecoveryCodes.userId, session.user.id), eq(mfaRecoveryCodes.codeHash, hash), isNull(mfaRecoveryCodes.usedAt)));
    if (!row) {
      await audit(db, "auth.mfa_failed", { phase: "login", method: "recovery_code" });
      throw new ServiceError("invalid_mfa_code", "The code is not valid");
    }
    recoveryId = row.id;
  }

  const policy = await getAuthPolicy(db, session.user.countryId);
  const absolute = new Date(now.getTime() + policy.sessionAbsoluteHours * 3_600_000);
  const idle = new Date(now.getTime() + policy.sessionIdleMinutes * 60_000);
  const expiresAt = idle < absolute ? idle : absolute;

  return db.transaction(async (tx) => {
    let remaining: number | null = null;
    if (matchedStep !== null) {
      // Conditional update: two concurrent requests with the same code cannot both pass.
      const res = await tx
        .update(userMfa)
        .set({ lastUsedStep: matchedStep, updatedAt: now })
        .where(and(eq(userMfa.userId, session.user.id), sql`(${userMfa.lastUsedStep} IS NULL OR ${userMfa.lastUsedStep} < ${matchedStep})`))
        .returning({ userId: userMfa.userId });
      if (res.length === 0) throw new ServiceError("invalid_mfa_code", "The code is not valid");
    } else if (recoveryId) {
      const res = await tx
        .update(mfaRecoveryCodes)
        .set({ usedAt: now })
        .where(and(eq(mfaRecoveryCodes.id, recoveryId), isNull(mfaRecoveryCodes.usedAt)))
        .returning({ id: mfaRecoveryCodes.id });
      if (res.length === 0) throw new ServiceError("invalid_mfa_code", "The code is not valid");
      const [left] = await tx
        .select({ n: count() })
        .from(mfaRecoveryCodes)
        .where(and(eq(mfaRecoveryCodes.userId, session.user.id), isNull(mfaRecoveryCodes.usedAt)));
      remaining = left?.n ?? 0;
      await audit(tx, "auth.mfa_recovery_used", { recoveryCodesRemaining: remaining });
    }
    await tx
      .update(sessions)
      .set({ mfaVerifiedAt: now, expiresAt, absoluteExpiresAt: absolute, lastSeenAt: now })
      .where(eq(sessions.id, session.sessionId));

    let trustedDevice: VerifyResult["trustedDevice"];
    if (input.rememberDevice) {
      const { token, tokenHash } = newSessionToken();
      const deviceExpires = new Date(now.getTime() + config.trustedDeviceDays * 86_400_000);
      await tx.insert(trustedDevices).values({
        userId: session.user.id,
        tokenHash,
        expiresAt: deviceExpires,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
      });
      trustedDevice = { token, expiresAt: deviceExpires };
    }
    await audit(tx, "auth.mfa_verified", { method: matchedStep !== null ? "totp" : "recovery_code", rememberDevice: Boolean(input.rememberDevice) });
    return { expiresAt, usedRecoveryCode: recoveryId !== null, recoveryCodesRemaining: remaining, trustedDevice };
  });
}

/** Turns the factor off: password and a current code are both required; refused when the role makes it mandatory. */
export async function disableMfa(
  db: Db,
  session: AuthenticatedSession,
  input: { password: string; code: string },
  meta: LoginMeta = {},
  config: MfaConfig = mfaConfigFromEnv(),
): Promise<void> {
  await bucketsFor(db, session.user.id, meta, config);
  const user = await loadUser(db, session.user.id);
  const audit = auditOf(session, meta);
  if (!user.passwordHash || !(await verifyPassword(user.passwordHash, input.password))) {
    await audit(db, "auth.mfa_failed", { phase: "disable", reason: "bad_password" });
    throw new ServiceError("invalid_credentials", "Current password is incorrect");
  }
  if (holdsMfaRequiredRole(session.user, config.requiredRoles)) {
    throw new ServiceError("conflict", "A second factor is required for your role and cannot be disabled");
  }
  const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, user.id));
  if (!factor?.confirmedAt) throw new ServiceError("conflict", "No second factor is enrolled");
  const matched = verifyTotp({ secretBase32: openSecret(factor.secretEncrypted), code: input.code, lastUsedStep: factor.lastUsedStep });
  if (matched === null) {
    await audit(db, "auth.mfa_failed", { phase: "disable", method: "totp" });
    throw new ServiceError("invalid_mfa_code", "The code is not valid");
  }
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.delete(userMfa).where(eq(userMfa.userId, user.id));
    await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
    await tx.update(trustedDevices).set({ revokedAt: now }).where(and(eq(trustedDevices.userId, user.id), isNull(trustedDevices.revokedAt)));
    await tx.update(users).set({ mfaEnabled: false, updatedAt: now }).where(eq(users.id, user.id));
    await audit(tx, "auth.mfa_disabled", { mfaEnabled: false, trustedDevicesRevoked: true }, { mfaEnabled: true });
  });
}

/** New set of recovery codes (the previous ones stop working); a current code proves the authenticator is at hand. */
export async function regenerateRecoveryCodes(
  db: Db,
  session: AuthenticatedSession,
  input: { code: string },
  meta: LoginMeta = {},
  config: MfaConfig = mfaConfigFromEnv(),
): Promise<{ recoveryCodes: string[] }> {
  await bucketsFor(db, session.user.id, meta, config);
  const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, session.user.id));
  if (!factor?.confirmedAt) throw new ServiceError("conflict", "No second factor is enrolled");
  const audit = auditOf(session, meta);
  const matched = verifyTotp({ secretBase32: openSecret(factor.secretEncrypted), code: input.code, lastUsedStep: factor.lastUsedStep });
  if (matched === null) {
    await audit(db, "auth.mfa_failed", { phase: "recovery_codes", method: "totp" });
    throw new ServiceError("invalid_mfa_code", "The code is not valid");
  }
  return db.transaction(async (tx) => {
    await tx.update(userMfa).set({ lastUsedStep: matched, updatedAt: new Date() }).where(eq(userMfa.userId, session.user.id));
    const recoveryCodes = await insertRecoveryCodes(tx, session.user.id);
    await audit(tx, "auth.mfa_recovery_codes_regenerated", { recoveryCodes: recoveryCodes.length });
    return { recoveryCodes };
  });
}

/** Revokes one trusted device of the caller, or all of them. */
export async function revokeTrustedDevices(db: Db, session: AuthenticatedSession, deviceId: string | "all", meta: LoginMeta = {}): Promise<{ revoked: number }> {
  const audit = auditOf(session, meta);
  return db.transaction(async (tx) => {
    const where =
      deviceId === "all"
        ? and(eq(trustedDevices.userId, session.user.id), isNull(trustedDevices.revokedAt))
        : and(eq(trustedDevices.userId, session.user.id), eq(trustedDevices.id, deviceId), isNull(trustedDevices.revokedAt));
    const rows = await tx.update(trustedDevices).set({ revokedAt: new Date() }).where(where).returning({ id: trustedDevices.id });
    if (deviceId !== "all" && rows.length === 0) throw new ServiceError("not_found", "Device not found");
    if (rows.length) await audit(tx, "auth.trusted_device_revoked", { devices: rows.length, all: deviceId === "all" });
    return { revoked: rows.length };
  });
}

/**
 * Administrator reset (lost phone): removes the factor, the recovery codes and the trusted devices, revokes every
 * session and restarts the grace period. The user is told by e-mail (system message, no preference can silence it).
 */
export async function resetMfaByAdmin(db: Db, ctx: RequestContext, userId: string): Promise<{ hadFactor: boolean }> {
  if (!can(ctx.actor, "user:manage")) throw new ServiceError("forbidden", "Administrator role required");
  const target = await loadUser(db, userId);
  const now = new Date();
  return db.transaction(async (tx) => {
    const [factor] = await tx.select({ confirmedAt: userMfa.confirmedAt }).from(userMfa).where(eq(userMfa.userId, userId));
    const hadFactor = Boolean(factor?.confirmedAt);
    await tx.delete(userMfa).where(eq(userMfa.userId, userId));
    await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, userId));
    await tx.update(trustedDevices).set({ revokedAt: now }).where(and(eq(trustedDevices.userId, userId), isNull(trustedDevices.revokedAt)));
    await tx.update(users).set({ mfaEnabled: false, mfaGraceStartedAt: null, updatedAt: now }).where(eq(users.id, userId));
    await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: target.countryId,
      action: "user.mfa_reset",
      entityType: "user",
      entityId: userId,
      previous: { mfaEnabled: target.mfaEnabled },
      next: { mfaEnabled: false, sessionsRevoked: true, trustedDevicesRevoked: true },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    if (target.status === "active") {
      await enqueueNotification(tx, {
        source: "system",
        event: "mfa_reset",
        countryId: target.countryId,
        priority: "critical",
        recipients: [{ kind: "user", userId }],
        channels: ["email"],
        forceChannels: true,
        payload: { link: "/account/security" },
        dedupeKey: `mfa_reset:${userId}:${now.getTime()}`,
        now,
      });
    }
    return { hadFactor };
  });
}

/** Checks a "remember this device" cookie at sign-in; touches last_used_at when it is valid. */
export async function consumeTrustedDevice(db: Executor, userId: string, token: string | null | undefined): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const rows = await db
    .update(trustedDevices)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(trustedDevices.tokenHash, hashToken(token)), eq(trustedDevices.userId, userId), isNull(trustedDevices.revokedAt), sql`${trustedDevices.expiresAt} > now()`))
    .returning({ id: trustedDevices.id });
  return rows.length > 0;
}
