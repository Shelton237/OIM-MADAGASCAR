import { PgBoss } from "pg-boss";
import { loadRootEnv } from "@mdp/db/env-file";

loadRootEnv();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, msg, time: new Date().toISOString(), ...extra }));

// pg-boss keeps its queues in PostgreSQL (schema "pgboss"): no Redis. Business jobs (ingestion, analytics,
// reports, exports) are registered by their own agents under apps/worker/<area>/; none exist yet.
const boss = new PgBoss({ connectionString: databaseUrl, application_name: "mdp-worker" });
boss.on("error", (err: Error) => log("error", "pg-boss error", { err: err.message }));

await boss.start();
log("info", "worker started");

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("info", "worker stopping", { signal });
  await boss.stop({ graceful: true, timeout: 20_000 });
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
