import { createServer } from "node:http";
import { PgBoss } from "pg-boss";
import { createDb } from "@mdp/db";
import { loadRootEnv } from "@mdp/db/env-file";
import { registerAnalyticsJobs } from "@mdp/analytics/jobs";
import { registerAnalyticsProviders } from "@mdp/analytics/providers";
import { startIntegrationsWorker } from "@mdp/integrations";
import { registerCoreJobs } from "../core";
import { createReportMailer, smtpConfigFromEnv } from "../core/channels";
import { registerIngestionJobs } from "@mdp/ingestion";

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
await registerCoreJobs(boss, createDb(databaseUrl, { max: 3 }), log);
// KoBo ingestion: webhook jobs, scheduled catch-up, schema sync, reprocessing, partitions (backend-ingestion).
await registerIngestionJobs(boss, createDb(databaseUrl, { max: 5 }), log);
// Indicators, aggregates, thresholds and alerts (backend-analytics), then the data providers of reports and exports.
const analyticsDb = createDb(databaseUrl, { max: 4 });
await registerAnalyticsJobs(boss, analyticsDb, log);
registerAnalyticsProviders(analyticsDb);
// Reports, exports and DHIS2 (backend-integrations): the tables report_runs / report_deliveries / export_jobs are the
// queues. Scheduled reports are e-mailed with the SMTP_* settings; the PDF copies use PDF_CONVERTER_URL (optional).
const smtp = smtpConfigFromEnv();
const integrations = startIntegrationsWorker({ db: createDb(databaseUrl, { max: 3 }), log, mailer: smtp ? createReportMailer(smtp) : null });
log("info", "worker started");

// Minimal liveness endpoint for container health checks.
const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
createServer((req, res) => {
  res.statusCode = req.url === "/health" ? 200 : 404;
  res.end(req.url === "/health" ? "ok" : "not found");
}).listen(healthPort, "0.0.0.0");

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("info", "worker stopping", { signal });
  await integrations.stop();
  await boss.stop({ graceful: true, timeout: 20_000 });
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
