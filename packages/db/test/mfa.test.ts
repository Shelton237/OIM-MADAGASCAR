import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { authenticateSession, login, type AuthenticatedSession } from "../src/auth";
import { listAudit } from "../src/audit";
import type { Db } from "../src/client";
import { ServiceError } from "../src/errors";
import {
  beginEnrolment,
  confirmEnrolment,
  disableMfa,
  getMfaStatus,
  regenerateRecoveryCodes,
  resetMfaByAdmin,
  revokeTrustedDevices,
  verifySecondFactor,
  type MfaConfig,
} from "../src/mfa";
import { mfaRecoveryCodes, notificationOutbox, sessions, trustedDevices, userMfa, users } from "../src/schema";
import { totp } from "../src/totp";
import { LOGIN_OPTS, closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb } from "./helpers";

const CONFIG: MfaConfig = { issuer: "MDP test", requiredRoles: [], graceDays: 7, trustedDeviceDays: 30, rateLimitMax: 100, rateLimitWindowSeconds: 60 };
const REQUIRED: MfaConfig = { ...CONFIG, requiredRoles: ["administrator"], graceDays: 0 };
const OPTS = { ...LOGIN_OPTS, mfa: CONFIG };

/** Code of the next time step: the enrolment consumed the current one (anti-replay), the window accepts +1. */
const nextCode = (secret: string) => totp(secret, Date.now() + 30_000);

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof ServiceError ? e.code : "other";
  }
  return undefined;
}

/** Signs in with the password and resolves the session (pending or full). */
async function signIn(db: Db, email: string, password: string, extra: { trustedDeviceToken?: string | null; config?: MfaConfig } = {}) {
  const res = await login(db, { email, password, trustedDeviceToken: extra.trustedDeviceToken }, { ...OPTS, mfa: extra.config ?? CONFIG }, { ip: "198.51.100.7" });
  const session = (await authenticateSession(db, res.token, extra.config ?? CONFIG)) as AuthenticatedSession;
  return { res, session };
}

/** Enrols TOTP for a user that is signed in; returns the secret and the recovery codes. */
async function enrol(db: Db, session: AuthenticatedSession, config = CONFIG) {
  const start = await beginEnrolment(db, session, {}, config);
  const confirmed = await confirmEnrolment(db, session, { code: totp(start.secret) }, {}, config);
  return { secret: start.secret, recoveryCodes: confirmed.recoveryCodes };
}

describeDb("second factor (TOTP)", () => {
  let db: Db;
  let countryId: string;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TM");
  });
  afterAll(async () => closeDb(db));

  it("enrols with a first valid code, issues recovery codes once and revokes the other sessions", async () => {
    const u = await makeUser(db, countryId);
    const other = await signIn(db, u.email, u.password);
    const { session } = await signIn(db, u.email, u.password);
    expect(session.mfaVerified).toBe(true);

    const start = await beginEnrolment(db, session, {}, CONFIG);
    expect(start.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(start.otpauthUrl).toContain(`secret=${start.secret}`);
    expect(start.otpauthUrl).toContain("issuer=MDP+test");
    // Not active yet: the status says pending, the user flag is still off.
    const pending = await getMfaStatus(db, session, { config: CONFIG });
    expect(pending).toMatchObject({ enabled: false, pendingEnrolment: true });

    expect(await code(confirmEnrolment(db, session, { code: "000000" }, {}, CONFIG))).toBe("invalid_mfa_code");
    const { recoveryCodes } = await confirmEnrolment(db, session, { code: totp(start.secret) }, {}, CONFIG);
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);

    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.mfaEnabled).toBe(true);
    const [factor] = await db.select().from(userMfa).where(eq(userMfa.userId, u.user.id));
    expect(factor?.confirmedAt).not.toBeNull();
    expect(factor?.secretEncrypted).not.toContain(start.secret);
    // Only hashes of the recovery codes are stored.
    const stored = await db.select().from(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, u.user.id));
    expect(stored).toHaveLength(10);
    for (const s of stored) expect(recoveryCodes.some((c) => s.codeHash.includes(c.replace("-", "")))).toBe(false);
    // The other session is gone, this one stays and is verified.
    expect(await authenticateSession(db, other.res.token, CONFIG)).toBeNull();
    expect((await authenticateSession(db, (await signIn(db, u.email, u.password)).res.token, CONFIG))?.mfaVerified).toBe(false);

    const events = await listAudit(db, { entityId: u.user.id, action: "auth.mfa_enrolled" });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0]?.newValue)).not.toContain(start.secret);
    expect(JSON.stringify(events[0]?.newValue)).not.toContain(recoveryCodes[0]?.replace("-", ""));
    const started = await listAudit(db, { entityId: u.user.id, action: "auth.mfa_enrolment_started" });
    expect(started).toHaveLength(1);
  });

  it("asks for the code after the password, refuses a replayed code and audits failures", async () => {
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    const { secret } = await enrol(db, first.session);

    const { res, session } = await signIn(db, u.email, u.password);
    expect(res.mfaRequired).toBe(true);
    expect(session.mfaVerified).toBe(false);
    // Pending session: short lived (5 minutes), not the usual absolute limit.
    expect(res.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 1000);

    expect(await code(verifySecondFactor(db, session, { code: "123456", rememberDevice: false }, {}, CONFIG))).toBe("invalid_mfa_code");
    const good = nextCode(secret);
    const result = await verifySecondFactor(db, session, { code: good, rememberDevice: false }, {}, CONFIG);
    expect(result.usedRecoveryCode).toBe(false);
    expect(result.expiresAt.getTime()).toBeGreaterThan(res.expiresAt.getTime());
    const full = await authenticateSession(db, res.token, CONFIG);
    expect(full?.mfaVerified).toBe(true);

    // The same code on a new pending session is a replay.
    const again = await signIn(db, u.email, u.password);
    expect(await code(verifySecondFactor(db, again.session, { code: good, rememberDevice: false }, {}, CONFIG))).toBe("invalid_mfa_code");

    const failed = await listAudit(db, { entityId: u.user.id, action: "auth.mfa_failed" });
    expect(failed.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(failed.map((f) => f.newValue))).not.toContain(good);
    const logins = await listAudit(db, { entityId: u.user.id, action: "auth.login" });
    // listAudit returns the most recent event first.
    expect(logins[0]?.newValue).toMatchObject({ mfaPending: true, method: "password" });
  });

  it("accepts a recovery code once and reports how many are left", async () => {
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    const { secret, recoveryCodes } = await enrol(db, first.session);

    const { session } = await signIn(db, u.email, u.password);
    const typed = (recoveryCodes[0] as string).toLowerCase();
    const result = await verifySecondFactor(db, session, { recoveryCode: typed.replace("-", ""), rememberDevice: false }, {}, CONFIG);
    expect(result.usedRecoveryCode).toBe(true);
    expect(result.recoveryCodesRemaining).toBe(9);
    expect((await authenticateSession(db, (await signIn(db, u.email, u.password)).res.token, CONFIG))?.mfaVerified).toBe(false);

    const again = await signIn(db, u.email, u.password);
    expect(await code(verifySecondFactor(db, again.session, { recoveryCode: typed.replace("-", ""), rememberDevice: false }, {}, CONFIG))).toBe("invalid_mfa_code");
    expect(await listAudit(db, { entityId: u.user.id, action: "auth.mfa_recovery_used" })).toHaveLength(1);

    // Regenerating replaces the whole set.
    const verified = (await authenticateSession(db, first.res.token, CONFIG)) as AuthenticatedSession;
    const fresh = await regenerateRecoveryCodes(db, verified, { code: nextCode(secret) }, {}, CONFIG);
    expect(fresh.recoveryCodes).toHaveLength(10);
    expect(fresh.recoveryCodes).not.toContain(recoveryCodes[1]);
    const status = await getMfaStatus(db, verified, { config: CONFIG });
    expect(status.recoveryCodesRemaining).toBe(10);
    const again2 = await signIn(db, u.email, u.password);
    expect(await code(verifySecondFactor(db, again2.session, { recoveryCode: recoveryCodes[1] as string, rememberDevice: false }, {}, CONFIG))).toBe("invalid_mfa_code");
  });

  it("remembers a trusted device and forgets it on request", async () => {
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    const { secret } = await enrol(db, first.session);

    const { session } = await signIn(db, u.email, u.password);
    const result = await verifySecondFactor(db, session, { code: nextCode(secret), rememberDevice: true }, { userAgent: "Test/1.0" }, CONFIG);
    expect(result.trustedDevice?.token.length).toBeGreaterThan(30);
    const token = result.trustedDevice?.token as string;
    const [device] = await db.select().from(trustedDevices).where(eq(trustedDevices.userId, u.user.id));
    expect(device?.tokenHash).not.toBe(token);

    // With the cookie: no second step.
    const trusted = await signIn(db, u.email, u.password, { trustedDeviceToken: token });
    expect(trusted.res.mfaRequired).toBe(false);
    expect(trusted.session.mfaVerified).toBe(true);
    // A forged or foreign token does nothing.
    expect((await signIn(db, u.email, u.password, { trustedDeviceToken: "not-a-token" })).res.mfaRequired).toBe(true);

    const status = await getMfaStatus(db, trusted.session, { currentDeviceToken: token, config: CONFIG });
    expect(status.trustedDevices).toHaveLength(1);
    expect(status.trustedDevices[0]?.current).toBe(true);
    await revokeTrustedDevices(db, trusted.session, status.trustedDevices[0]?.id as string);
    expect((await signIn(db, u.email, u.password, { trustedDeviceToken: token })).res.mfaRequired).toBe(true);
    expect(await code(revokeTrustedDevices(db, trusted.session, "00000000-0000-4000-8000-000000000000"))).toBe("not_found");
  });

  it("forces the roles listed in the configuration: grace period, then blocked until enrolled", async () => {
    const admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    const sevenDays = { ...REQUIRED, graceDays: 7 };
    const inGrace = await signIn(db, admin.email, admin.password, { config: sevenDays });
    expect(inGrace.res.mfaObligation.status).toBe("grace");
    expect(inGrace.session.mfaObligation.status).toBe("grace");
    const [row] = await db.select().from(users).where(eq(users.id, admin.user.id));
    expect(row?.mfaGraceStartedAt).not.toBeNull();

    // Zero days of grace: blocked at once (the period started at the previous sign-in).
    const blocked = await signIn(db, admin.email, admin.password, { config: REQUIRED });
    expect(blocked.session.mfaObligation.status).toBe("blocked");
    // Enrolment lifts the obligation.
    const { secret } = await enrol(db, blocked.session, REQUIRED);
    const after = await signIn(db, admin.email, admin.password, { config: REQUIRED });
    expect(after.res.mfaRequired).toBe(true);
    expect(after.session.mfaObligation.status).toBe("none");
    // Disabling is refused while the role requires the factor.
    const verified = (await authenticateSession(db, blocked.res.token, REQUIRED)) as AuthenticatedSession;
    expect(await code(disableMfa(db, verified, { password: admin.password, code: nextCode(secret) }, {}, REQUIRED))).toBe("conflict");

    // A role that is not listed is never forced.
    const project = await makeProject(db, countryId);
    const analyst = await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] });
    expect((await signIn(db, analyst.email, analyst.password, { config: REQUIRED })).session.mfaObligation.status).toBe("none");
  });

  it("lets an administrator reset a user's factor: everything removed, sessions revoked, user notified", async () => {
    const admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    const { secret } = await enrol(db, first.session);
    const { session } = await signIn(db, u.email, u.password);
    await verifySecondFactor(db, session, { code: nextCode(secret), rememberDevice: true }, {}, CONFIG);

    expect(await code(resetMfaByAdmin(db, ctxOf(u.user), admin.user.id))).toBe("forbidden");
    const result = await resetMfaByAdmin(db, ctxOf(admin.user), u.user.id);
    expect(result.hadFactor).toBe(true);
    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.mfaEnabled).toBe(false);
    expect(await db.select().from(userMfa).where(eq(userMfa.userId, u.user.id))).toHaveLength(0);
    expect(await db.select().from(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, u.user.id))).toHaveLength(0);
    expect(await db.select().from(trustedDevices).where(and(eq(trustedDevices.userId, u.user.id), isNull(trustedDevices.revokedAt)))).toHaveLength(0);
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, u.user.id), isNull(sessions.revokedAt)))).toHaveLength(0);
    expect(await listAudit(db, { entityId: u.user.id, action: "user.mfa_reset" })).toHaveLength(1);
    const mails = await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.userId, u.user.id), eq(notificationOutbox.event, "mfa_reset")));
    expect(mails).toHaveLength(1);
    expect(mails[0]?.channel).toBe("email");
    // Password alone signs in again.
    expect((await signIn(db, u.email, u.password)).res.mfaRequired).toBe(false);
  });

  it("turns the factor off with password and code, and refuses otherwise", async () => {
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    const { secret } = await enrol(db, first.session);
    const verified = (await authenticateSession(db, first.res.token, CONFIG)) as AuthenticatedSession;
    expect(await code(disableMfa(db, verified, { password: "wrong", code: totp(secret) }, {}, CONFIG))).toBe("invalid_credentials");
    expect(await code(disableMfa(db, verified, { password: u.password, code: "000000" }, {}, CONFIG))).toBe("invalid_mfa_code");
    await disableMfa(db, verified, { password: u.password, code: nextCode(secret) }, {}, CONFIG);
    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.mfaEnabled).toBe(false);
    expect(await listAudit(db, { entityId: u.user.id, action: "auth.mfa_disabled" })).toHaveLength(1);
    expect((await signIn(db, u.email, u.password)).res.mfaRequired).toBe(false);
  });

  it("limits code attempts per account like the password", async () => {
    const u = await makeUser(db, countryId);
    const first = await signIn(db, u.email, u.password);
    await enrol(db, first.session);
    // The enrolment confirmation already counted one attempt in the account bucket.
    const strict = { ...CONFIG, rateLimitMax: 3 };
    const { session } = await signIn(db, u.email, u.password);
    expect(await code(verifySecondFactor(db, session, { code: "000000", rememberDevice: false }, {}, strict))).toBe("invalid_mfa_code");
    expect(await code(verifySecondFactor(db, session, { code: "000000", rememberDevice: false }, {}, strict))).toBe("invalid_mfa_code");
    expect(await code(verifySecondFactor(db, session, { code: "000000", rememberDevice: false }, {}, strict))).toBe("rate_limited");
  });
});
