import { loadRootEnv } from "../src/env-file";
import { migrateDown, migrateUp } from "../src/migrate";

loadRootEnv();

const direction = process.argv[2];
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

try {
  if (direction === "up") {
    const ran = await migrateUp(url);
    console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Database is up to date");
  } else if (direction === "down") {
    const steps = Number(process.argv[3] ?? 1);
    if (!Number.isInteger(steps) || steps < 1) throw new Error("Usage: db:rollback [steps]");
    const reverted = await migrateDown(url, steps);
    console.log(reverted.length ? `Reverted: ${reverted.join(", ")}` : "Nothing to revert");
  } else {
    throw new Error("Usage: migrate.ts <up|down> [steps]");
  }
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
