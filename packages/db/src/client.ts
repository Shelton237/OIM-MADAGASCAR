import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };
/** Either the database or a transaction handle; both expose the same query API. */
export type Executor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function createDb(connectionString: string, options: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });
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
