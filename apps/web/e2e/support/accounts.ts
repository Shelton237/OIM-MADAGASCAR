import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Demonstration accounts of the campaign. Nothing is hard-coded here: the e-mails and the generated passwords are read
 * from the file written by `scripts/seed-demo-users.ts` (DEMO_USERS_FILE, one line per account: role, e-mail, password,
 * tab-separated), and the development analyst used for the isolation scenario from the root `.env.local` written by
 * `db:seed`. Both files are git-ignored and never printed.
 */
export const ROLES = ["administrator", "project_manager", "country_analyst", "hq_reviewer"] as const;
export type DemoRole = (typeof ROLES)[number];

export interface Credentials {
  email: string;
  password: string;
}

/** `testDir` is apps/web/e2e (Playwright's `config.rootDir`); the repository root is three levels up. */
export function repoRoot(testDir: string): string {
  return resolve(testDir, "..", "..", "..");
}

export function accountsFile(testDir: string): string {
  return process.env.E2E_ACCOUNTS_FILE ?? join(repoRoot(testDir), ".e2e-accounts.tsv");
}

/** Session files written by the setup project, one per role, under apps/web/e2e/.auth (git-ignored). */
export function storageStatePath(testDir: string, role: DemoRole): string {
  return join(testDir, ".auth", `${role}.json`);
}

/** Parses the DEMO_USERS_FILE format. Throws a clear message when the file is missing: the campaign cannot run blind. */
export function loadDemoAccounts(testDir: string): Record<DemoRole, Credentials> {
  const file = accountsFile(testDir);
  if (!existsSync(file)) {
    throw new Error(
      `Demo accounts file not found: ${file}. Run "DEMO_SEED=1 DEMO_USERS_FILE=${file} pnpm --filter @mdp/db exec tsx scripts/seed-demo-users.ts" ` +
        "after db:seed-demo, or set E2E_ACCOUNTS_FILE (docs/qa/recette-e2e.md).",
    );
  }
  const found: Partial<Record<DemoRole, Credentials>> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [role, email, password] = line.split("\t");
    if (role && email && password && (ROLES as readonly string[]).includes(role)) found[role as DemoRole] = { email, password };
  }
  const missing = ROLES.filter((r) => !found[r]);
  if (missing.length) throw new Error(`Demo accounts file ${file} lacks the roles: ${missing.join(", ")}`);
  return found as Record<DemoRole, Credentials>;
}

/**
 * Development analyst (projects "hiv" and "mpox", never the demo project), from DEV_ANALYST_EMAIL / DEV_ANALYST_PASSWORD
 * of the environment or of the root `.env.local`. Returns null when absent: the isolation scenario is then skipped.
 */
export function loadOtherProjectAnalyst(testDir: string): Credentials | null {
  const fromEnv = { email: process.env.DEV_ANALYST_EMAIL, password: process.env.DEV_ANALYST_PASSWORD };
  if (fromEnv.email && fromEnv.password) return { email: fromEnv.email, password: fromEnv.password };
  const file = process.env.E2E_ENV_FILE ?? join(repoRoot(testDir), ".env.local");
  if (!existsSync(file)) return null;
  const vars = new Map<string, string>();
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    vars.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim().replace(/^["']|["']$/g, ""));
  }
  const email = vars.get("DEV_ANALYST_EMAIL");
  const password = vars.get("DEV_ANALYST_PASSWORD");
  return email && password ? { email, password } : null;
}
