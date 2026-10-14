import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };
/** Connection handed to pool "connect" listeners (re-exported so callers need no direct dependency on pg types). */
export type PgPoolClient = pg.PoolClient;
/** Extra pool settings (timeouts, application name) for dedicated pools such as health probes. */
export type PgPoolOptions = Omit<pg.PoolConfig, "connectionString" | "max">;
/** Either the database or a transaction handle; both expose the same query API. */
export type Executor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function createDb(connectionString: string, options: { max?: number; pool?: PgPoolOptions } = {}): Db {
  const pool = new pg.Pool({ ...options.pool, connectionString, max: options.max ?? 10 });
  pool.on("error", () => {
    /* idle client errors are surfaced on the next query */
  });
  return drizzle(pool, { schema }) as Db;
}

const globalForDb = globalThis as unknown as { __mdpDb?: Db };

/** Process-wide singleton (survives Next.js hot reloads in development). */
export function getDb(): Db {
  if (!globalForDb.__mdpDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalForDb.__mdpDb = createDb(url);
  }
  return globalForDb.__mdpDb;
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
