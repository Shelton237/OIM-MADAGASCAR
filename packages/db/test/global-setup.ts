import pg from "pg";
import { migrateDown, migrateUp } from "../src/migrate";

/**
 * Prepares the integration database once per run: resets the public schema, applies all migrations,
 * reverts them all and re-applies them (proves the down migrations work).
 * Skipped when DATABASE_URL_TEST is not provided; DB tests are then reported as skipped.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    console.warn("[db tests] DATABASE_URL_TEST is not set: database integration tests will be skipped.");
    return;
  }
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) {
    throw new Error(`Refusing to reset database "${dbName}": the name of a test database must contain "test"`);
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
  await migrateUp(url);
  const all = await migrateDown(url, 1000);
  if (all.length === 0) throw new Error("Rollback reverted nothing");
  await migrateUp(url);
}
