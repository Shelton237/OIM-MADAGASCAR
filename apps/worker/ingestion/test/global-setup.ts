import pg from "pg";
import { migrateDown, migrateUp } from "../../../../packages/db/src/migrate";

/**
 * Prepares the integration database once per run: resets the public schema and pgboss schema, applies all migrations,
 * reverts them all and applies them again (proves the down migrations). Skipped without DATABASE_URL_TEST.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    console.warn("[ingestion tests] DATABASE_URL_TEST is not set: database integration tests will be skipped.");
    return;
  }
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) throw new Error(`Refusing to reset database "${dbName}": the name of a test database must contain "test"`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS pgboss CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
  await migrateUp(url);
  const reverted = await migrateDown(url, 1000);
  if (reverted.length === 0) throw new Error("Rollback reverted nothing");
  await migrateUp(url);
}
