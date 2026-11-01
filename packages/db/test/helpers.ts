import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe } from "vitest";
import { DEFAULT_AUTH_POLICY, defaultWorkflowConfig, type Role } from "@mdp/shared";
import { closeDb, createDb, type Db } from "../src/client";
import { loadSessionUser, type RequestContext, type SessionUser } from "../src/context";
import { hashPassword } from "../src/passwords";
import { countries, memberships, projects, users } from "../src/schema";
import { workflowConfigs } from "../src/schema-core";

process.env.SECRET_KEY ??= "test-secret-key-test-secret-key-0123456789";
process.env.APP_BASE_URL ??= "http://localhost:3000";
process.env.DATABASE_URL ??= process.env.DATABASE_URL_TEST ?? "postgresql://unused";

export const TEST_URL = process.env.DATABASE_URL_TEST;
/** Use instead of `describe` for suites that need PostgreSQL. */
export const describeDb = describe.skipIf(!TEST_URL);

export function openDb(): Db {
  return createDb(TEST_URL as string, { max: 4 });
}
export { closeDb };

/** Each test file gets its own country so country-scoped settings (policy) never leak between files. */
export async function ensureCountry(db: Db, code: string): Promise<string> {
  await db.insert(countries).values({ code, name: `Test ${code}` }).onConflictDoNothing();
  const [row] = await db.select().from(countries).where(eq(countries.code, code));
  return row!.id;
}

/** A password that satisfies the default policy; random per call, never reused across tests. */
export function strongPassword(): string {
  return `Aa1!${randomUUID()}`;
}

export const uniqueEmail = (prefix = "user") => `${prefix}-${randomUUID().slice(0, 8)}@example.test`;

export async function makeUser(
  db: Db,
  countryId: string,
  opts: { email?: string; password?: string; status?: "active" | "disabled"; roles?: { role: Role; projectId?: string | null }[] } = {},
): Promise<{ user: SessionUser; email: string; password: string }> {
  const password = opts.password ?? strongPassword();
  const email = opts.email ?? uniqueEmail();
  const [row] = await db
    .insert(users)
    .values({ countryId, email, name: email.split("@")[0] as string, passwordHash: await hashPassword(password), status: opts.status ?? "active", passwordChangedAt: new Date() })
    .returning();
  for (const r of opts.roles ?? []) {
    await db.insert(memberships).values({ userId: row!.id, role: r.role, projectId: r.role === "administrator" ? null : (r.projectId ?? null) });
  }
  return { user: (await loadSessionUser(db, row!.id))!, email, password };
}

/**
 * A project; without `levels`, the three-level defaults of a new project (ADR-0025). `levels: 2` stores the historical
 * two-level circuit (what migration 0082 gave the projects that existed before it).
 */
export async function makeProject(db: Db, countryId: string, code?: string, opts: { levels?: 2 | 3 } = {}) {
  const [row] = await db
    .insert(projects)
    .values({ countryId, code: code ?? `p-${randomUUID().slice(0, 8)}`, name: "Test project" })
    .returning();
  if (opts.levels === 2) {
    const cfg = defaultWorkflowConfig(2);
    await db.insert(workflowConfigs).values({
      projectId: row!.id,
      countryId,
      transitions: cfg.transitions,
      exportableStates: cfg.exportableStates,
      blockOnOpenThreads: false,
      levels: 2,
    });
  }
  return row!;
}

export async function reload(db: Db, u: SessionUser): Promise<SessionUser> {
  return (await loadSessionUser(db, u.id))!;
}

export const ctxOf = (actor: SessionUser): RequestContext => ({ actor, ip: "203.0.113.9", requestId: "test" });

export const LOGIN_OPTS = { rateLimitMax: 100, rateLimitWindowSeconds: 60 };
export { DEFAULT_AUTH_POLICY };
