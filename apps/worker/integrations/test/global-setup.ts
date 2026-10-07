import pg from "pg";
import { migrateDown, migrateUp } from "../../../../packages/db/src/migrate";

/**
 * Resets the test database (its name must contain "test"), applies every migration, reverts them all and applies
 * them again (proves the down migrations of the whole set, including 0060-0061). Skipped without DATABASE_URL_TEST.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    console.warn("[integrations tests] DATABASE_URL_TEST is not set: database tests are skipped.");
    return;
  }
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) throw new Error(`Refusing to reset database "${dbName}": its name must contain "test"`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
  await migrateUp(url);
  await migrateDown(url, 1000);
  await migrateUp(url);
}
