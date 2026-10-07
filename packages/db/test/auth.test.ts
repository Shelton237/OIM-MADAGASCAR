import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { authenticateSession, changeOwnPassword, login, logout } from "../src/auth";
import { listAudit } from "../src/audit";
import { type Db } from "../src/client";
import { ServiceError } from "../src/errors";
import { sessions, users } from "../src/schema";
import { updateAuthPolicy } from "../src/settings";
import { LOGIN_OPTS, closeDb, ctxOf, describeDb, ensureCountry, makeUser, openDb, strongPassword } from "./helpers";

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof ServiceError ? e.code : "other";
  }
  return undefined;
}

describeDb("local authentication", () => {
  let db: Db;
  let countryId: string;
  let admin: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TB");
    admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    await updateAuthPolicy(db, countryId, { lockoutThreshold: 3, lockoutMinutes: 15, sessionIdleMinutes: 10 }, { id: admin.user.id, email: admin.email });
  });
  afterAll(async () => closeDb(db));

  it("logs in with valid credentials and resolves the session", async () => {
    const u = await makeUser(db, countryId);
    const res = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS, { ip: "198.51.100.1" });
    expect(res.token.length).toBeGreaterThan(30);
    const session = await authenticateSession(db, res.token);
    expect(session?.user.id).toBe(u.user.id);
    // Only a hash of the token is stored.
    const rows = await db.select().from(sessions).where(eq(sessions.userId, u.user.id));
    expect(rows[0]?.tokenHash).not.toBe(res.token);
  });

  it("gives the same generic error for unknown account and wrong password", async () => {
    const u = await makeUser(db, countryId);
    const a = await login(db, { email: u.email, password: "wrong" }, LOGIN_OPTS).catch((e: ServiceError) => e);
    const b = await login(db, { email: "nobody@example.test", password: "wrong" }, LOGIN_OPTS).catch((e: ServiceError) => e);
    expect((a as ServiceError).code).toBe("invalid_credentials");
    expect((b as ServiceError).message).toBe((a as ServiceError).message);
  });

  it("locks the account after N failures, even for the right password, and audits it", async () => {
    const u = await makeUser(db, countryId);
    for (let i = 0; i < 3; i++) {
      expect(await code(login(db, { email: u.email, password: "bad" }, LOGIN_OPTS))).toBe("invalid_credentials");
    }
    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.lockedUntil && row.lockedUntil.getTime() > Date.now()).toBe(true);
    expect(await code(login(db, { email: u.email, password: u.password }, LOGIN_OPTS))).toBe("invalid_credentials");
    const events = await listAudit(db, { entityId: u.user.id, action: "auth.account_locked" });
    expect(events).toHaveLength(1);
  });

  it("accepts the right password once the lock has expired and resets the counter", async () => {
    const u = await makeUser(db, countryId);
    for (let i = 0; i < 3; i++) await code(login(db, { email: u.email, password: "bad" }, LOGIN_OPTS));
    await db.update(users).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(users.id, u.user.id));
    await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.failedLoginCount).toBe(0);
    expect(row?.lockedUntil).toBeNull();
  });

  it("does not lock below the threshold and a success resets failures", async () => {
    const u = await makeUser(db, countryId);
    await code(login(db, { email: u.email, password: "bad" }, LOGIN_OPTS));
    await code(login(db, { email: u.email, password: "bad" }, LOGIN_OPTS));
    await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    const [row] = await db.select().from(users).where(eq(users.id, u.user.id));
    expect(row?.failedLoginCount).toBe(0);
  });

  it("rate limits login attempts per account and per IP", async () => {
    const opts = { rateLimitMax: 3, rateLimitWindowSeconds: 60 };
    const u = await makeUser(db, countryId);
    for (let i = 0; i < 3; i++) await code(login(db, { email: u.email, password: "x" }, opts));
    let err: unknown;
    try {
      await login(db, { email: u.email, password: u.password }, opts);
    } catch (e) {
      err = e;
    }
    expect((err as ServiceError).code).toBe("rate_limited");
    expect((err as ServiceError).headers?.["Retry-After"]).toBeDefined();

    const ip = "192.0.2.77";
    for (let i = 0; i < 3; i++) await code(login(db, { email: `a${i}@example.test`, password: "x" }, opts, { ip }));
    expect(await code(login(db, { email: "other@example.test", password: "x" }, opts, { ip }))).toBe("rate_limited");
  });

  it("rejects disabled users", async () => {
    const u = await makeUser(db, countryId, { status: "disabled" });
    expect(await code(login(db, { email: u.email, password: u.password }, LOGIN_OPTS))).toBe("invalid_credentials");
  });

  it("expires idle sessions and absolute sessions", async () => {
    const u = await makeUser(db, countryId);
    const a = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, u.user.id));
    expect(await authenticateSession(db, a.token)).toBeNull();

    const b = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await db.update(sessions).set({ absoluteExpiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, u.user.id));
    expect(await authenticateSession(db, b.token)).toBeNull();
  });

  it("honours the configured idle timeout when creating a session", async () => {
    const u = await makeUser(db, countryId);
    const res = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    const delta = res.expiresAt.getTime() - Date.now();
    expect(delta).toBeLessThanOrEqual(10 * 60_000);
    expect(delta).toBeGreaterThan(9 * 60_000);
  });

  it("invalidates the session on logout and when the user is disabled", async () => {
    const u = await makeUser(db, countryId);
    const a = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await logout(db, (await authenticateSession(db, a.token))!);
    expect(await authenticateSession(db, a.token)).toBeNull();

    const b = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, u.user.id));
    expect(await authenticateSession(db, b.token)).toBeNull();
  });

  it("flags sessions of MFA-enrolled users as not verified (MFA-ready gate)", async () => {
    const u = await makeUser(db, countryId);
    await db.update(users).set({ mfaEnabled: true }).where(eq(users.id, u.user.id));
    const res = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    expect(res.mfaRequired).toBe(true);
    expect((await authenticateSession(db, res.token))?.mfaVerified).toBe(false);
  });

  describe("password change", () => {
    it("enforces the policy, revokes other sessions and clears must-change", async () => {
      const u = await makeUser(db, countryId);
      await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, u.user.id));
      const s1 = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
      const s2 = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
      expect(s1.mustChangePassword).toBe(true);
      const session2 = (await authenticateSession(db, s2.token))!;

      expect(await code(changeOwnPassword(db, session2, { currentPassword: "nope", newPassword: strongPassword() }))).toBe("invalid_credentials");
      expect(await code(changeOwnPassword(db, session2, { currentPassword: u.password, newPassword: "weak" }))).toBe("weak_password");

      const next = strongPassword();
      await changeOwnPassword(db, session2, { currentPassword: u.password, newPassword: next });
      expect(await authenticateSession(db, s1.token)).toBeNull();
      expect(await authenticateSession(db, s2.token)).not.toBeNull();
      await login(db, { email: u.email, password: next }, LOGIN_OPTS);
      expect(await code(login(db, { email: u.email, password: u.password }, LOGIN_OPTS))).toBe("invalid_credentials");
    });
  });

  it("never writes passwords or hashes into the audit log", async () => {
    const u = await makeUser(db, countryId);
    await code(login(db, { email: u.email, password: "secret-attempt-123" }, LOGIN_OPTS));
    await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    const rows = await listAudit(db, { entityId: u.user.id });
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain("secret-attempt-123");
    expect(dump).not.toContain(u.password);
    expect(dump).not.toContain("argon2");
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["auth.login", "auth.login_failed"]));
  });

  it("lets the administrator context be built from a session user", () => {
    expect(ctxOf(admin.user).actor.email).toBe(admin.email);
  });
});
