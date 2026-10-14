import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { MIGRATIONS_DIR, migrateDown, migrateUp } from "../../../../packages/db/src/migrate";

/**
 * Prepares the integration database once per run: resets the public schema, applies the migrations, reverts the
 * analytics range and re-applies it (proves the down migrations). All migrations are applied: since 1.3.0 the alert
 * evaluation enqueues gateway notifications (0077) and reads the observation view of 0079, which depends on the data
 * quality columns of 0075. ANALYTICS_TEST_ALL_MIGRATIONS is kept for compatibility and changes nothing.
 * Skipped when DATABASE_URL_TEST is not provided.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    console.warn("[analytics tests] DATABASE_URL_TEST is not set: database integration tests will be skipped.");
    return;
  }
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) throw new Error(`Refusing to reset database "${dbName}": the name of a test database must contain "test"`);

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }

  let dir = MIGRATIONS_DIR;
  let tmp: string | null = null;
  if (!process.env.ANALYTICS_TEST_ALL_MIGRATIONS) {
    tmp = mkdtempSync(join(tmpdir(), "mdp-analytics-mig-"));
    mkdirSync(tmp, { recursive: true });
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      const n = Number(f.slice(0, 4));
      if (n >= 1) cpSync(join(MIGRATIONS_DIR, f), join(tmp, f));
    }
    dir = tmp;
  }
  try {
    await migrateUp(url, dir);
    const reverted = await migrateDown(url, 1000, dir);
    if (reverted.length === 0) throw new Error("Rollback reverted nothing");
    await migrateUp(url, dir);
  } finally {
    if (tmp && existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
  }
}
