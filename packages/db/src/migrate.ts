import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

interface Migration {
  version: string;
  name: string;
  up: string;
  down: string;
}

/** Migrations are pairs `NNNN_name.up.sql` / `NNNN_name.down.sql`; both files are mandatory (R-NF-5). */
export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir);
  const ups = files.filter((f) => f.endsWith(".up.sql")).sort();
  return ups.map((upFile) => {
    const base = upFile.replace(/\.up\.sql$/, "");
    const downFile = `${base}.down.sql`;
    if (!files.includes(downFile)) throw new Error(`Migration ${base} has no down file`);
    const m = /^(\d{4})_(.+)$/.exec(base);
    if (!m) throw new Error(`Invalid migration file name: ${base}`);
    return {
      version: m[1] as string,
      name: m[2] as string,
      up: readFileSync(join(dir, upFile), "utf8"),
      down: readFileSync(join(dir, downFile), "utf8"),
    };
  });
}

const LOCK_ID = 727_001;

const DURATION = /^\d+\s*(ms|s|min|h)?$/;

export interface MigrationTimeouts {
  /** Longest wait for a table lock: a migration that cannot get its lock fails fast instead of queueing every query behind it. */
  lockTimeout: string;
  /** Longest single statement of a migration. */
  statementTimeout: string;
}

/**
 * Timeouts applied to each migration transaction (SET LOCAL). Defaults: lock 5 s, statement 15 min; overridden by
 * MIGRATION_LOCK_TIMEOUT / MIGRATION_STATEMENT_TIMEOUT (PostgreSQL durations such as 10s, 30min; 0 disables).
 * A lock timeout during a deployment stops it before the application is updated: run it again at a quieter moment
 * (docs/runbooks/deploiement.md).
 */
export function migrationTimeouts(env: Record<string, string | undefined> = process.env): MigrationTimeouts {
  const pick = (name: string, fallback: string): string => {
    const v = env[name]?.trim();
    if (!v) return fallback;
    if (!DURATION.test(v)) throw new Error(`${name} must be a duration such as 5s, 15min or 0 (got "${v}")`);
    return v;
  };
  return { lockTimeout: pick("MIGRATION_LOCK_TIMEOUT", "5s"), statementTimeout: pick("MIGRATION_STATEMENT_TIMEOUT", "15min") };
}

async function begin(client: pg.Client, t: MigrationTimeouts): Promise<void> {
  await client.query("BEGIN");
  await client.query("SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)", [t.lockTimeout, t.statementTimeout]);
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    return await fn(client);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    await client.end();
  }
}

async function applied(client: pg.Client): Promise<string[]> {
  const r = await client.query<{ version: string }>("SELECT version FROM schema_migrations ORDER BY version");
  return r.rows.map((x) => x.version);
}

/** Applies every pending migration, each in its own transaction. Returns the applied versions. */
export async function migrateUp(url: string, dir?: string): Promise<string[]> {
  const migrations = loadMigrations(dir);
  const timeouts = migrationTimeouts();
  return withClient(url, async (client) => {
    const done = new Set(await applied(client));
    const ran: string[] = [];
    for (const m of migrations) {
      if (done.has(m.version)) continue;
      try {
        await begin(client, timeouts);
        await client.query(m.up);
        await client.query("INSERT INTO schema_migrations (version, name) VALUES ($1, $2)", [m.version, m.name]);
        await client.query("COMMIT");
        ran.push(m.version);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${m.version}_${m.name} failed: ${(err as Error).message}`);
      }
    }
    return ran;
  });
}

/** Reverts the `steps` most recent migrations (default 1). Returns the reverted versions. */
export async function migrateDown(url: string, steps = 1, dir?: string): Promise<string[]> {
  const migrations = loadMigrations(dir);
  const timeouts = migrationTimeouts();
  return withClient(url, async (client) => {
    const done = await applied(client);
    const toRevert = done.slice(-steps).reverse();
    const reverted: string[] = [];
    for (const version of toRevert) {
      const m = migrations.find((x) => x.version === version);
      if (!m) throw new Error(`Applied migration ${version} has no file on disk`);
      try {
        await begin(client, timeouts);
        await client.query(m.down);
        await client.query("DELETE FROM schema_migrations WHERE version = $1", [version]);
        await client.query("COMMIT");
        reverted.push(version);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Rollback of ${m.version}_${m.name} failed: ${(err as Error).message}`);
      }
    }
    return reverted;
  });
}
