import type { Db } from "@mdp/db";
import { defaultExportDeps, enqueueDueScheduledExports, processNextExportJob, type ExportDeps } from "./export/service";
import { processNextReportRun } from "./reports/service";

/**
 * Worker side of the integrations area. The tables report_runs and export_jobs are the queues: the web API inserts
 * rows (status queued), this loop claims them with FOR UPDATE SKIP LOCKED, so any number of workers can run in
 * parallel and a crash only delays a job (stale `running` rows are reclaimed). No message broker is needed between
 * web and worker.
 */

export interface IntegrationsWorkerOptions {
  db: Db;
  intervalMs?: number;
  deps?: ExportDeps;
  log?: (level: string, msg: string, extra?: Record<string, unknown>) => void;
}

/** Drains everything that is due right now. Returns the number of units of work done (used by tests). */
export async function runIntegrationsOnce(db: Db, deps: ExportDeps = defaultExportDeps): Promise<number> {
  let done = 0;
  await enqueueDueScheduledExports(db, deps);
  while (await processNextReportRun(db, deps.now)) done++;
  while (await processNextExportJob(db, deps)) done++;
  return done;
}

export function startIntegrationsWorker(opts: IntegrationsWorkerOptions): { stop(): Promise<void> } {
  const log = opts.log ?? (() => undefined);
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const tick = async () => {
    if (stopped) return;
    try {
      const n = await runIntegrationsOnce(opts.db, opts.deps);
      if (n > 0) log("info", "integrations jobs processed", { count: n });
    } catch (err) {
      log("error", "integrations loop error", { err: (err as Error).message });
    }
  };
  const timer = setInterval(() => {
    running = running.then(tick);
  }, opts.intervalMs ?? 5000);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
