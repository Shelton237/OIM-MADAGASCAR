import { createServer } from "node:http";
import { PgBoss } from "pg-boss";
import { createDb, createGuardedFetch, type Db, type PgPoolClient } from "@mdp/db";
import { loadRootEnv } from "@mdp/db/env-file";
import { registerAnalyticsJobs } from "@mdp/analytics/jobs";
import { registerAnalyticsProviders } from "@mdp/analytics/providers";
import { startIntegrationsWorker } from "@mdp/integrations";
import { registerCoreJobs } from "../core";
import { createReportMailer, smtpConfigFromEnv } from "../core/channels";
import { registerIngestionJobs } from "@mdp/ingestion";
import { checkHealth, healthHandler, type HealthProbes } from "./health";
import { heartbeatConfigFromEnv, startHeartbeat, type HeartbeatDetails } from "./heartbeat";
import { registerMaintenanceJobs } from "./maintenance";

loadRootEnv();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, msg, time: new Date().toISOString(), ...extra }));

// The server-wide statement_timeout (deploy/docker-compose.prod.yml, PG_STATEMENT_TIMEOUT) protects the web requests;
// worker jobs (nightly rebuild, exports, catch-up) legitimately run longer: their pools use WORKER_STATEMENT_TIMEOUT.
const TIMEOUT_RE = /^\d+\s*(ms|s|min|h)?$/;
const workerStatementTimeout = (process.env.WORKER_STATEMENT_TIMEOUT ?? "30min").trim();
if (!TIMEOUT_RE.test(workerStatementTimeout)) {
  console.error("WORKER_STATEMENT_TIMEOUT must look like 30min, 600s or 0");
  process.exit(1);
}
function workerDb(max: number): Db {
  const db = createDb(databaseUrl as string, { max });
  db.$client.on("connect", (client: PgPoolClient) => {
    // Queued before the first query of the new connection.
    client.query("SELECT set_config('statement_timeout', $1, false)", [workerStatementTimeout]).catch(() => undefined);
  });
  return db;
}

// pg-boss keeps its queues in PostgreSQL (schema "pgboss"): no Redis. Business jobs (ingestion, analytics,
// reports, exports) are registered by their own agents under apps/worker/<area>/; none exist yet.
const boss = new PgBoss({ connectionString: databaseUrl, application_name: "mdp-worker" });
boss.on("error", (err: Error) => log("error", "pg-boss error", { err: err.message }));

let bossStarted = false;
let stopping = false;
await boss.start();
bossStarted = true;
await registerCoreJobs(boss, workerDb(3), log);
// KoBo ingestion: webhook jobs, scheduled catch-up, schema sync, reprocessing, partitions (backend-ingestion).
await registerIngestionJobs(boss, workerDb(5), log);
// Indicators, aggregates, thresholds and alerts (backend-analytics), then the data providers of reports and exports.
const analyticsDb = workerDb(4);
await registerAnalyticsJobs(boss, analyticsDb, log);
registerAnalyticsProviders(analyticsDb);
// Reports, exports and DHIS2 (backend-integrations): the tables report_runs / report_deliveries / export_jobs are the
// queues. Scheduled reports are e-mailed with the SMTP_* settings; the PDF copies use PDF_CONVERTER_URL (optional).
const smtp = smtpConfigFromEnv();
const integrations = startIntegrationsWorker({ db: workerDb(3), log, mailer: smtp ? createReportMailer(smtp) : null });
// Retention purge and audit log export (ADR-0022).
await registerMaintenanceJobs(boss, workerDb(2), log);
log("info", "worker started");

// Health endpoint (src/health.ts): database reachable and pg-boss started, else 503. Its own one-connection pool so that
// a saturated job pool does not make the container look dead, and a dead database does make it look unhealthy.
const healthPool = createDb(databaseUrl as string, {
  max: 1,
  pool: {
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 60_000,
    statement_timeout: 3000,
    query_timeout: 3000,
    application_name: "mdp-worker-health",
  },
}).$client;
const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const probes: HealthProbes = {
  pingDb: async () => {
    await healthPool.query("SELECT 1");
  },
  bossStarted: () => bossStarted && !stopping,
  details: async () => {
    // pg-boss 10+ keeps every job in pgboss.job (state enum). Counts of pending work per queue.
    const queues = await healthPool.query<{ name: string; state: string; n: number }>(
      `SELECT name, state::text AS state, count(*)::int AS n FROM pgboss.job
        WHERE state IN ('created', 'retry', 'active', 'failed') GROUP BY name, state ORDER BY name, state`,
    );
    const byQueue: Record<string, Record<string, number>> = {};
    for (const r of queues.rows) (byQueue[r.name] ??= {})[r.state] = r.n;
    const catchUp = await healthPool.query<{ age_s: number | null }>(
      "SELECT extract(epoch FROM now() - max(last_catchup_at))::int AS age_s FROM kobo_connectors",
    );
    return { queues: byQueue, lastCatchUpAgeSeconds: catchUp.rows[0]?.age_s ?? null, uptimeSeconds: Math.round(process.uptime()) };
  },
};
const handle = healthHandler(probes, { token: process.env.WORKER_HEALTH_TOKEN?.trim() || null });

// Outbound heartbeat to an external monitor (src/heartbeat.ts, WORKER_HEARTBEAT_URL): optional; an invalid value stops
// the start so that a typo is visible in the deployment rather than silently disabling the alert.
let heartbeat: { stop(): void } | null = null;
try {
  const hbConfig = heartbeatConfigFromEnv();
  if (hbConfig) {
    heartbeat = startHeartbeat({
      cfg: hbConfig,
      probe: async () => {
        const health = await checkHealth(probes, 2000);
        let details: HeartbeatDetails | null = null;
        if (health.db === "ok" && probes.details) details = (await probes.details().catch(() => null)) as unknown as HeartbeatDetails | null;
        return { health, details };
      },
      fetch: createGuardedFetch({ label: "Heartbeat" }),
      log,
    });
    log("info", "heartbeat enabled", { intervalSeconds: hbConfig.intervalMs / 1000, catchUpMaxAgeSeconds: hbConfig.catchUpMaxAgeSeconds });
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
createServer((req, res) => {
  handle(req, res).catch(() => {
    res.statusCode = 503;
    res.end("unhealthy");
  });
}).listen(healthPort, "0.0.0.0");

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  heartbeat?.stop();
  log("info", "worker stopping", { signal });
  await integrations.stop();
  await boss.stop({ graceful: true, timeout: 20_000 });
  await healthPool.end().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
