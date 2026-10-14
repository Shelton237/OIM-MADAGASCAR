import type { PgBoss } from "pg-boss";
import { exportAuditEvents, runRetentionPurge, type Db } from "@mdp/db";

/**
 * Data-protection maintenance (ADR-0022):
 * - `core.retention.purge` every day at 03:23 UTC: retention and minimisation (packages/db/src/retention.ts);
 * - `core.audit.export` every day at 00:47 UTC when AUDIT_EXPORT_DIR is set: NDJSON copy of the previous days' audit log.
 */

export const MAINTENANCE_QUEUES = {
  retention: "core.retention.purge",
  auditExport: "core.audit.export",
} as const;

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

export async function registerMaintenanceJobs(boss: PgBoss, db: Db, log: Log, env: Record<string, string | undefined> = process.env): Promise<void> {
  for (const name of Object.values(MAINTENANCE_QUEUES)) await boss.createQueue(name);

  await boss.work(MAINTENANCE_QUEUES.retention, async () => {
    const counts = await runRetentionPurge(db);
    log("info", "retention purge done", { ...counts });
  });
  await boss.schedule(MAINTENANCE_QUEUES.retention, env.RETENTION_PURGE_CRON || "23 3 * * *");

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
