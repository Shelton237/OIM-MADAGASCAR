import type { PgBoss } from "pg-boss";
import type { Db } from "@mdp/db";
import { projectsWithIndicators, rebuildProject, refreshProject } from "./compute";
import { evaluateProject } from "./evaluate";
import { PROJECT_TIME_ZONE } from "./periods";

/**
 * pg-boss jobs of the analytics area (registered by apps/worker/src/index.ts):
 *  - analytics.tick       every minute: incremental refresh of the aggregates, then threshold evaluation (when data changed
 *                         or every 5 minutes, because relative windows move with the calendar)
 *  - analytics.reconcile  every night: full recomputation of every project (repairs records that changed day, bulk edits)
 * Alert messages are queued in the notification gateway's outbox and delivered by the core dispatcher (ADR-0021).
 * Pages never trigger computation; they only read the aggregate tables (R-NF-7).
 */

export const ANALYTICS_QUEUES = {
  tick: "analytics.tick",
  reconcile: "analytics.reconcile",
} as const;

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

export async function runTick(db: Db, log: Log, now: Date = new Date()): Promise<void> {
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
}

export async function registerAnalyticsJobs(boss: PgBoss, db: Db, log: Log): Promise<void> {
  for (const name of Object.values(ANALYTICS_QUEUES)) await boss.createQueue(name);

  await boss.work(ANALYTICS_QUEUES.tick, async () => {
    await runTick(db, log);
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
