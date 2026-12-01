import { sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import type { Db } from "@mdp/db";
import { INGESTION_QUEUES, isOfflineAssetUid, type CatchUpJob, type IngestionAlertJob, type IngestSubmissionJob, type IngestSubmissionRefJob, type ReconcileJob, type ReprocessJob, type SchemaSyncJob } from "@mdp/shared";
import { dueCatchUps, dueReconciliations, runCatchUp, runReconcile } from "./catchup";
import { getKoboClient } from "./connector";
import { logIngestion, type AlertSink } from "./failures";
import { discoverForms, syncFormSchema } from "./forms";
import { dropInbox, purgeExpiredInbox, readInbox } from "./inbox";
import { ingestSubmission } from "./ingest";
import { quarantineWatchConfig, quarantineWatchCron, runQuarantineWatch } from "./quarantine-watch";
import { ensureQueues, SUBMISSION_RETRY_LIMIT } from "./queue";
import { reprocessForm } from "./reprocess";
import { forms } from "@mdp/db";
import { and, eq, isNotNull } from "drizzle-orm";

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

/** Alerts go to the notification queue `notifications.email`, consumed by apps/worker/core (deliverIngestionAlert). */
export function queueAlertSink(boss: PgBoss): AlertSink {
  return async (alert: IngestionAlertJob) => {
    await boss.send(INGESTION_QUEUES.notification, alert);
  };
}

/** Months of partitions kept ahead of time. */
const PARTITION_MONTHS_AHEAD = 3;

export async function ensurePartitions(db: Db, from: Date = new Date()): Promise<string[]> {
  const out: string[] = [];
  for (let i = -1; i <= PARTITION_MONTHS_AHEAD; i++) {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
    try {
      const r = await db.execute<{ p: string }>(sql`SELECT mdp_ensure_submission_partition(${d.toISOString().slice(0, 10)}::date) AS p`);
      out.push(r.rows[0]!.p);
    } catch {
      // Rows already in the default partition for that month: the partition cannot be attached; the default keeps serving.
    }
  }
  return out;
}

/**
 * One queued submission. A reference job (webhook, 0078) reads the raw body from the inbox and deletes it once the
 * submission is processed, or on the last attempt; a body already gone (erased, expired) is skipped: the catch-up
 * recovers anything KoBo still holds. A job carrying the payload itself (queued before 0078) is processed as is.
 */
export async function processSubmissionJob(
  deps: Parameters<typeof ingestSubmission>[0],
  data: IngestSubmissionJob | IngestSubmissionRefJob,
  opts: { retryCount: number; finalAttempt: boolean },
  log: Log = () => undefined,
): Promise<void> {
  if (!("inboxId" in data)) {
    await ingestSubmission(deps, data, opts);
    return;
  }
  const payload = await readInbox(deps.db, data.inboxId);
  if (!payload) {
    log("warn", "webhook body no longer in the inbox", { inboxId: data.inboxId });
    return;
  }
  try {
    await ingestSubmission(deps, { countryId: data.countryId, payload, assetUid: data.assetUid ?? null, receivedAt: data.receivedAt, source: data.source }, opts);
  } catch (err) {
    if (opts.finalAttempt) await dropInbox(deps.db, data.inboxId);
    throw err;
  }
  await dropInbox(deps.db, data.inboxId);
}

/** Registers every ingestion queue consumer and cron schedule on the worker's pg-boss instance. */
export async function registerIngestionJobs(boss: PgBoss, db: Db, log: Log, env: Record<string, string | undefined> = process.env): Promise<void> {
  await ensureQueues(boss);
  const alert = queueAlertSink(boss);
  const deps = { db, alert };

  await boss.work<IngestSubmissionJob | IngestSubmissionRefJob>(INGESTION_QUEUES.submission, { localConcurrency: 4 }, async (jobs) => {
    for (const job of jobs) {
      await processSubmissionJob(deps, job.data, { retryCount: job.retryCount, finalAttempt: job.retryCount >= SUBMISSION_RETRY_LIMIT }, log);
    }
  });

  await boss.work<CatchUpJob>(INGESTION_QUEUES.catchUp, async (jobs) => {
    for (const job of jobs) {
      try {
        const r = await runCatchUp(deps, job.data);
        // A run stopped on its time budget is resumed by the next tick (dueCatchUps), not by a queue retry.
        const pending = r.forms.filter((f) => f.complete === false || f.skipped === "time_budget").length;
        log("info", "catch-up done", { forms: r.forms.length, skipped: r.skipped, pending });
      } catch (err) {
        // Already journaled and counted by runCatchUp; the next scheduled run waits for the failure backoff, so the
        // queue must not retry on its own (that would count each failure several times).
        log("warn", "catch-up failed", { err: (err as Error).message });
      }
    }
  });

  await boss.work<ReconcileJob>(INGESTION_QUEUES.reconcile, async (jobs) => {
    for (const job of jobs) {
      try {
        const r = await runReconcile(deps, job.data);
        log("info", "reconciliation done", {
          forms: r.forms.length, skipped: r.skipped,
          deleted: r.forms.reduce((n, f) => n + f.deleted, 0), missing: r.forms.reduce((n, f) => n + f.missing, 0),
        });
      } catch (err) {
        // Journaled and counted by runReconcile; the next tick retries after the connector backoff.
        log("warn", "reconciliation failed", { err: (err as Error).message });
      }
    }
  });

  await boss.work(INGESTION_QUEUES.catchUpTick, async () => {
    for (const countryId of await dueCatchUps(db)) {
      await boss.send(INGESTION_QUEUES.catchUp, { countryId, mode: "incremental" } satisfies CatchUpJob, { singletonKey: `${countryId}:all:incremental` });
    }
    for (const countryId of await dueReconciliations(db)) {
      await boss.send(INGESTION_QUEUES.reconcile, { countryId } satisfies ReconcileJob, { singletonKey: `${countryId}:all` });
    }
  });

  await boss.work<SchemaSyncJob>(INGESTION_QUEUES.schemaSync, async (jobs) => {
    for (const { data } of jobs) {
      const kobo = await getKoboClient(db, data.countryId);
      if (!kobo) continue;
      if (data.discover || !data.formId) await discoverForms(db, kobo, data.countryId);
      const targets = data.formId
        ? await db.select().from(forms).where(and(eq(forms.id, data.formId), eq(forms.countryId, data.countryId)))
        : await db.select().from(forms).where(and(eq(forms.countryId, data.countryId), isNotNull(forms.projectId)));
      for (const f of targets) {
        // An offline form was given its chance by the discovery above; without a matching asset there is nothing to sync.
        if (isOfflineAssetUid(f.assetUid) && !data.formId) continue;
        try {
          const r = await syncFormSchema(db, kobo, f);
          await logIngestion(db, { countryId: data.countryId, formId: f.id, source: "schema_sync", result: "success", details: { versionNumber: r.versionNumber, created: r.created, changes: r.changes } });
        } catch (err) {
          await logIngestion(db, { countryId: data.countryId, formId: f.id, source: "schema_sync", result: "failure", error: (err as Error).message });
        }
      }
    }
  });

  await boss.work<ReprocessJob>(INGESTION_QUEUES.reprocess, async (jobs) => {
    for (const job of jobs) log("info", "reprocess done", { ...(await reprocessForm(db, job.data)) });
  });

  await boss.work(INGESTION_QUEUES.partitions, async () => {
    log("info", "submission partitions ensured", { partitions: (await ensurePartitions(db)).length });
  });

  // Webhook bodies past their fallback life (INBOX_FALLBACK_TTL_HOURS): counts only, never a body (ADR-0027).
  await boss.work(INGESTION_QUEUES.inboxPurge, async () => {
    const r = await purgeExpiredInbox(db);
    if (r.deleted) log("warn", "expired webhook bodies deleted from the inbox; the catch-up recovers them", { ...r });
  });

  // Unresolved places waiting in the quarantine: who is told, reminded, then escalated to (quarantine-watch.ts).
  await boss.work(INGESTION_QUEUES.quarantineWatch, async () => {
    const r = await runQuarantineWatch(db, { config: quarantineWatchConfig(env) });
    if (r.queued) log("info", "quarantine notices queued", { ...r });
  });
  const watchCron = quarantineWatchCron(env);
  if (watchCron) await boss.schedule(INGESTION_QUEUES.quarantineWatch, watchCron);
  else await boss.unschedule(INGESTION_QUEUES.quarantineWatch);

  await boss.schedule(INGESTION_QUEUES.catchUpTick, "* * * * *");
  await boss.schedule(INGESTION_QUEUES.partitions, "17 2 * * *");
  await boss.schedule(INGESTION_QUEUES.inboxPurge, "7 * * * *");
  await ensurePartitions(db);
  log("info", "ingestion jobs registered");
}
