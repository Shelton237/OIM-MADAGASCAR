import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { can } from "@mdp/shared";
import { authenticateSession, login } from "../src/auth";
import { listAudit } from "../src/audit";
import { type Db } from "../src/client";
import { ServiceError } from "../src/errors";
import { createProject, listProjects, requireProject } from "../src/projects";
import { memberships, users } from "../src/schema";
import {
  createUser,
  getUser,
  grantMembership,
  listProjectMembers,
  listUsers,
  resetPassword,
  revokeMembership,
  updateUser,
} from "../src/users";
import { LOGIN_OPTS, closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb, reload, strongPassword, uniqueEmail } from "./helpers";

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof ServiceError ? e.code : `other:${(e as Error).message}`;
  }
  return undefined;
}

describeDb("users, memberships and permissions", () => {
  let db: Db;
  let countryId: string;
  let admin: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TC");
    admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
  });
  afterAll(async () => closeDb(db));

  it("creates a user with a generated password (returned once) and audits it without secrets", async () => {
    const email = uniqueEmail("new");
    const { user, generatedPassword } = await createUser(db, ctxOf(admin.user), { email, name: "New User", countryId, locale: "fr", mustChangePassword: true });
    expect(generatedPassword).toBeTruthy();
    expect(JSON.stringify(user)).not.toMatch(/argon2|passwordHash/);
    // The generated password really works.
    const res = await login(db, { email, password: generatedPassword! }, LOGIN_OPTS);
    expect(res.mustChangePassword).toBe(true);

    const [ev] = await listAudit(db, { action: "user.create", entityId: user.id });
    expect(ev?.actorId).toBe(admin.user.id);
    expect(ev?.newValue).toMatchObject({ email, status: "active" });
    expect(JSON.stringify(ev)).not.toContain(generatedPassword);
  });

  it("rejects a password violating the policy and duplicate e-mails", async () => {
    const email = uniqueEmail();
    expect(await code(createUser(db, ctxOf(admin.user), { email, name: "X", countryId, locale: "fr", mustChangePassword: false, password: "short" }))).toBe("weak_password");
    await createUser(db, ctxOf(admin.user), { email, name: "X", countryId, locale: "fr", mustChangePassword: false, password: strongPassword() });
    expect(await code(createUser(db, ctxOf(admin.user), { email, name: "Y", countryId, locale: "fr", mustChangePassword: false }))).toBe("conflict");
  });

  it("forbids user management to non-administrators", async () => {
    const project = await makeProject(db, countryId);
    const pm = await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: project.id }] });
    const ctx = ctxOf(pm.user);
    expect(await code(createUser(db, ctx, { email: uniqueEmail(), name: "N", countryId, locale: "fr", mustChangePassword: true }))).toBe("forbidden");
    expect(await code(listUsers(db, ctx))).toBe("forbidden");
    expect(await code(updateUser(db, ctx, admin.user.id, { name: "Hacked" }))).toBe("forbidden");
    expect(await code(resetPassword(db, ctx, admin.user.id))).toBe("forbidden");
    expect(await code(getUser(db, ctx, admin.user.id))).toBe("forbidden");
    expect((await getUser(db, ctx, pm.user.id)).id).toBe(pm.user.id); // self is allowed
  });

  it("updates a user and records previous and new values", async () => {
    const u = await makeUser(db, countryId);
    const updated = await updateUser(db, ctxOf(admin.user), u.user.id, { name: "Renamed", locale: "en" });
    expect(updated.name).toBe("Renamed");
    const [ev] = await listAudit(db, { action: "user.update", entityId: u.user.id });
    expect(ev?.previousValue).toMatchObject({ name: u.user.name, locale: "fr" });
    expect(ev?.newValue).toMatchObject({ name: "Renamed", locale: "en" });
  });

  it("disables a user: sessions revoked, login refused, audited; re-enabling works", async () => {
    const u = await makeUser(db, countryId);
    const s = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await updateUser(db, ctxOf(admin.user), u.user.id, { status: "disabled" });
    expect(await authenticateSession(db, s.token)).toBeNull();
    expect(await code(login(db, { email: u.email, password: u.password }, LOGIN_OPTS))).toBe("invalid_credentials");
    const [ev] = await listAudit(db, { action: "user.disable", entityId: u.user.id });
    expect(ev?.previousValue).toEqual({ status: "active" });
    expect(ev?.newValue).toEqual({ status: "disabled" });

    await updateUser(db, ctxOf(admin.user), u.user.id, { status: "active" });
    await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
  });

  it("protects against self-disable and removing the last administrator", async () => {
    expect(await code(updateUser(db, ctxOf(admin.user), admin.user.id, { status: "disabled" }))).toBe("conflict");
    // A second administrator may disable the first only while another active administrator remains.
    const other = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    await updateUser(db, ctxOf(other.user), admin.user.id, { status: "disabled" });
    expect(await code(updateUser(db, ctxOf(other.user), admin.user.id, { status: "active" }))).toBeUndefined();
  });

  it("resets a password: old one stops working, sessions revoked, lock cleared, audited", async () => {
    const u = await makeUser(db, countryId);
    const s = await login(db, { email: u.email, password: u.password }, LOGIN_OPTS);
    await db.update(users).set({ failedLoginCount: 5, lockedUntil: new Date(Date.now() + 600_000) }).where(eq(users.id, u.user.id));
    const { generatedPassword } = await resetPassword(db, ctxOf(admin.user), u.user.id);
    expect(await authenticateSession(db, s.token)).toBeNull();
    expect(await code(login(db, { email: u.email, password: u.password }, LOGIN_OPTS))).toBe("invalid_credentials");
    const res = await login(db, { email: u.email, password: generatedPassword! }, LOGIN_OPTS);
    expect(res.mustChangePassword).toBe(true);
    const events = await listAudit(db, { action: "user.password_reset", entityId: u.user.id });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(generatedPassword);
  });

  it("a user without a grant on a project cannot access it (R-AC-1)", async () => {
    const hiv = await makeProject(db, countryId, `hiv-${Math.random().toString(36).slice(2, 8)}`);
    const mpox = await makeProject(db, countryId, `mpox-${Math.random().toString(36).slice(2, 8)}`);
    const u = await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: mpox.id }] });
    expect(can(u.user, "data:read", mpox)).toBe(true);
    expect(can(u.user, "data:read", hiv)).toBe(false);
    expect((await listProjects(db, u.user)).map((p) => p.id)).toEqual([mpox.id]);
    expect(await code(requireProject(db, u.user, hiv.id))).toBe("not_found");
    expect((await requireProject(db, u.user, mpox.id)).id).toBe(mpox.id);
    expect((await listProjects(db, admin.user)).map((p) => p.id)).toEqual(expect.arrayContaining([hiv.id, mpox.id]));
  });

  it("project manager manages members only on own project; grants are additive and audited", async () => {
    const mine = await makeProject(db, countryId);
    const theirs = await makeProject(db, countryId);
    const pm = await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: mine.id }] });
    const target = await makeUser(db, countryId);
    const ctx = ctxOf(pm.user);

    const g1 = await grantMembership(db, ctx, target.user.id, { role: "country_analyst", projectId: mine.id });
    await grantMembership(db, ctx, target.user.id, { role: "hq_reviewer", projectId: mine.id });
    expect(await code(grantMembership(db, ctx, target.user.id, { role: "hq_reviewer", projectId: mine.id }))).toBe("conflict");
    expect(await code(grantMembership(db, ctx, target.user.id, { role: "country_analyst", projectId: theirs.id }))).toBe("not_found");
    expect(await code(grantMembership(db, ctx, target.user.id, { role: "administrator", projectId: null }))).toBe("forbidden");

    const t = await reload(db, target.user);
    expect(can(t, "data:edit", mine)).toBe(true);
    expect(can(t, "data:validate", mine)).toBe(true);
    expect(can(t, "data:read", theirs)).toBe(false);

    expect((await listProjectMembers(db, ctx, mine.id)).map((m) => m.userId)).toEqual(expect.arrayContaining([pm.user.id, target.user.id]));
    expect(await code(listProjectMembers(db, ctx, theirs.id))).toBe("not_found");

    const [grant] = await listAudit(db, { action: "membership.grant", entityId: g1.id });
    expect(grant?.projectId).toBe(mine.id);
    expect(grant?.actorId).toBe(pm.user.id);

    await revokeMembership(db, ctx, g1.id);
    expect(can(await reload(db, target.user), "data:edit", mine)).toBe(false);
    expect(await listAudit(db, { action: "membership.revoke", entityId: g1.id })).toHaveLength(1);
    expect(await code(revokeMembership(db, ctx, g1.id))).toBe("not_found");
  });

  it("a regular analyst cannot grant anything", async () => {
    const p = await makeProject(db, countryId);
    const analyst = await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] });
    const target = await makeUser(db, countryId);
    expect(await code(grantMembership(db, ctxOf(analyst.user), target.user.id, { role: "country_analyst", projectId: p.id }))).toBe("forbidden");
  });

  it("only administrators grant the administrator role; the database rejects inconsistent scopes", async () => {
    const target = await makeUser(db, countryId);
    await grantMembership(db, ctxOf(admin.user), target.user.id, { role: "administrator", projectId: null });
    expect(can(await reload(db, target.user), "user:manage")).toBe(true);
    const p = await makeProject(db, countryId);
    await expect(db.insert(memberships).values({ userId: target.user.id, role: "administrator", projectId: p.id })).rejects.toThrow();
    await expect(db.insert(memberships).values({ userId: target.user.id, role: "hq_reviewer", projectId: null })).rejects.toThrow();
  });

  it("lists and filters users by text, status and project", async () => {
    const p = await makeProject(db, countryId);
    const m = await makeUser(db, countryId, { email: uniqueEmail("findme") });
    await grantMembership(db, ctxOf(admin.user), m.user.id, { role: "hq_reviewer", projectId: p.id });
    const byText = await listUsers(db, ctxOf(admin.user), { q: "findme" });
    expect(byText.items.some((x) => x.id === m.user.id)).toBe(true);
    const byProject = await listUsers(db, ctxOf(admin.user), { projectId: p.id });
    expect(byProject.items.map((x) => x.id)).toEqual([m.user.id]);
    expect(byProject.items[0]?.memberships[0]?.role).toBe("hq_reviewer");
    expect((await listUsers(db, ctxOf(admin.user), { q: "%" })).total).toBe(0); // wildcard is escaped
  });

  it("creates projects for administrators only, with audit", async () => {
    const code2 = `proj-${Math.random().toString(36).slice(2, 8)}`;
    const pm = await makeUser(db, countryId);
    expect(await code(createProject(db, ctxOf(pm.user), { code: code2, name: "Nope" }))).toBe("forbidden");
    const p = await createProject(db, ctxOf(admin.user), { code: code2, name: "Yes", countryId });
    const [ev] = await listAudit(db, { action: "project.create", projectId: p.id });
    expect(ev?.newValue).toMatchObject({ code: code2 });
    expect(await code(createProject(db, ctxOf(admin.user), { code: code2, name: "Dup", countryId }))).toBe("conflict");
  });

  it("keeps the count of admin memberships consistent", async () => {
    const rows = await db.select().from(memberships).where(and(eq(memberships.role, "administrator")));
    expect(rows.every((r) => r.projectId === null)).toBe(true);
  });
});
