import type { PgBoss } from "pg-boss";
import type { Db } from "@mdp/db";
import { projectsWithIndicators, rebuildProject, refreshProject } from "./compute";
import { evaluateProject } from "./evaluate";
import { ChannelRegistry, dispatchNotifications, EmailChannel, smtpTransportFromEnv } from "./notify";
import { PROJECT_TIME_ZONE } from "./periods";

/**
 * pg-boss jobs of the analytics area (registered by apps/worker/src/index.ts):
 *  - analytics.tick       every minute: incremental refresh of the aggregates, then threshold evaluation (when data changed
 *                         or every 5 minutes, because relative windows move with the calendar), then notification delivery
 *  - analytics.reconcile  every night: full recomputation of every project (repairs records that changed day, bulk edits)
 * Pages never trigger computation; they only read the aggregate tables (R-NF-7).
 */

export const ANALYTICS_QUEUES = {
  tick: "analytics.tick",
  reconcile: "analytics.reconcile",
} as const;

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

export function buildChannelRegistry(env: Record<string, string | undefined> = process.env): ChannelRegistry {
  const registry = new ChannelRegistry();
  const smtp = smtpTransportFromEnv(env);
  if (smtp) registry.register(new EmailChannel(smtp.transport, smtp.from));
  // Phase 2: registry.register(new WhatsAppChannel(...)) - no other change is needed (R-AL-7).
  return registry;
}

export async function runTick(db: Db, registry: ChannelRegistry, log: Log, now: Date = new Date()): Promise<void> {
  const projects = await projectsWithIndicators(db);
  const everyFive = now.getUTCMinutes() % 5 === 0;
  for (const projectId of projects) {
    try {
      const r = await refreshProject(db, projectId);
      if (r.skipped === "locked") continue;
      if (r.rebuilt.length || r.incremental.length || everyFive) {
        const e = await evaluateProject(db, projectId, { now });
        if (e.raised || e.resolved || e.repeated) log("info", "alerts evaluated", { projectId, ...e });
      }
    } catch (err) {
      log("error", "analytics tick failed for project", { projectId, err: err instanceof Error ? err.message : String(err) });
    }
  }
  const d = await dispatchNotifications(db, registry);
  if (d.claimed) log("info", "notifications dispatched", { ...d });
}

export async function registerAnalyticsJobs(boss: PgBoss, db: Db, log: Log): Promise<void> {
  const registry = buildChannelRegistry();
  if (registry.names().length === 0) log("warn", "no notification channel configured (SMTP_HOST is empty): alert notifications stay queued");

  for (const name of Object.values(ANALYTICS_QUEUES)) await boss.createQueue(name);

  await boss.work(ANALYTICS_QUEUES.tick, async () => {
    await runTick(db, registry, log);
  });
  await boss.work(ANALYTICS_QUEUES.reconcile, async () => {
    for (const projectId of await projectsWithIndicators(db)) {
      const r = await rebuildProject(db, projectId);
      log("info", "analytics reconciled", { projectId, rows: r.rowsWritten });
    }
  });

  await boss.schedule(ANALYTICS_QUEUES.tick, "* * * * *", null, { tz: PROJECT_TIME_ZONE });
  await boss.schedule(ANALYTICS_QUEUES.reconcile, "0 2 * * *", null, { tz: PROJECT_TIME_ZONE });
  log("info", "analytics jobs registered");
}
