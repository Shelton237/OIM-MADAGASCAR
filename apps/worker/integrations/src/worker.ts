import type { Db } from "@mdp/db";
import { defaultExportDeps, enqueueDueScheduledExports, processNextExportJob, type ExportDeps } from "./export/service";
import {
  enqueueDueReportDeliveries,
  enqueuePublishedReportDeliveries,
  processNextDelivery,
  startQueuedDeliveries,
  type ReportMailer,
} from "./reports/distribution";
import { processNextReportRun } from "./reports/service";

/**
 * Worker side of the integrations area. The tables report_runs, report_deliveries and export_jobs are the queues: the
 * web API inserts rows (status queued), this loop claims them with FOR UPDATE SKIP LOCKED, so any number of workers
 * can run in parallel and a crash only delays a job (stale `running` rows are reclaimed). No message broker is needed
 * between web and worker.
 */

export interface IntegrationsWorkerOptions {
  db: Db;
  intervalMs?: number;
  deps?: ExportDeps;
  /** Sends the scheduled reports (SMTP); null or absent: deliveries fail with `mail_not_configured`. */
  mailer?: ReportMailer | null;
  /** PDF conversion service; undefined = PDF_CONVERTER_URL. */
  pdfUrl?: string | null;
  log?: (level: string, msg: string, extra?: Record<string, unknown>) => void;
}

export interface IntegrationsRunOptions {
  mailer?: ReportMailer | null;
  pdfUrl?: string | null;
  env?: Record<string, string | undefined>;
}

const logError = (msg: string, err: unknown) => console.error(JSON.stringify({ level: "error", msg, err: (err as Error).message }));

/** Drains everything that is due right now. Returns the number of units of work done (used by tests). */
export async function runIntegrationsOnce(db: Db, deps: ExportDeps = defaultExportDeps, opts: IntegrationsRunOptions = {}): Promise<number> {
  let done = 0;
  const delivery = { now: deps.now, mailer: opts.mailer ?? null, env: opts.env };
  await enqueueDueScheduledExports(db, deps);
  // Scheduled reports and reports sent on publication: deliveries are created, then their versions are queued.
  await enqueueDueReportDeliveries(db, delivery).catch((err) => logError("scheduled report deliveries failed", err));
  await enqueuePublishedReportDeliveries(db, delivery).catch((err) => logError("on-publish report deliveries failed", err));
  done += await startQueuedDeliveries(db, delivery).catch((err) => {
    logError("report deliveries not started", err);
    return 0;
  });
  while (await processNextReportRun(db, deps.now, { fetch: deps.fetch, ...(opts.pdfUrl !== undefined ? { pdfUrl: opts.pdfUrl } : {}) })) done++;
  while (await processNextExportJob(db, deps)) done++;
  // Deliveries whose versions are ready are sent (or held back); the others wait for the next tick.
  for (;;) {
    const r = await processNextDelivery(db, delivery);
    if (!r) break;
    if (r.progressed) done++;
  }
  return done;
}

export function startIntegrationsWorker(opts: IntegrationsWorkerOptions): { stop(): Promise<void> } {
  const log = opts.log ?? (() => undefined);
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const tick = async () => {
    if (stopped) return;
    try {
      const n = await runIntegrationsOnce(opts.db, opts.deps, { mailer: opts.mailer ?? null, pdfUrl: opts.pdfUrl });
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
