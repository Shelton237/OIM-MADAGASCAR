import type { PgBoss } from "pg-boss";
import { exportAuditEvents, runRetentionPurge, type Db } from "@mdp/db";
import { getDataProtectionEnv, retentionDefaults } from "@mdp/shared";

/**
 * Data-protection maintenance (ADR-0022, ADR-0027):
 * - `core.retention.purge` every day at 03:23 UTC: retention and minimisation (packages/db/src/retention.ts), with the
 *   deployment defaults (`RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT`, `INBOX_FALLBACK_TTL_HOURS`) validated here at start-up;
 * - `core.audit.export` every day at 00:47 UTC when AUDIT_EXPORT_DIR is set: NDJSON copy of the previous days' audit log.
 */

export const MAINTENANCE_QUEUES = {
  retention: "core.retention.purge",
  auditExport: "core.audit.export",
} as const;

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

export async function registerMaintenanceJobs(boss: PgBoss, db: Db, log: Log, env: Record<string, string | undefined> = process.env): Promise<void> {
  // Start-up check: an invalid value stops the worker rather than silently falling back (CLAUDE.md §4.1).
  const protection = getDataProtectionEnv(env);
  const defaults = retentionDefaults(env);
  for (const name of Object.values(MAINTENANCE_QUEUES)) await boss.createQueue(name);

  await boss.work(MAINTENANCE_QUEUES.retention, async () => {
    const counts = await runRetentionPurge(db, { defaults });
    log("info", "retention purge done", { ...counts });
  });
  await boss.schedule(MAINTENANCE_QUEUES.retention, env.RETENTION_PURGE_CRON || "23 3 * * *");
  log("info", "retention defaults in force", {
    rawPayloadMonthsDefault: defaults.rawPayloadMonths ?? "keep",
    inboxFallbackTtlHours: protection.INBOX_FALLBACK_TTL_HOURS,
  });

  const dir = env.AUDIT_EXPORT_DIR?.trim();
  if (dir) {
    await boss.work(MAINTENANCE_QUEUES.auditExport, async () => {
      const days = await exportAuditEvents(db, dir);
      log("info", "audit log exported", { days: days.length, events: days.reduce((n, d) => n + d.events, 0) });
    });
    await boss.schedule(MAINTENANCE_QUEUES.auditExport, "47 0 * * *");
  } else {
    await boss.unschedule(MAINTENANCE_QUEUES.auditExport);
  }
  log("info", "maintenance jobs registered", { auditExport: Boolean(dir) });
}
