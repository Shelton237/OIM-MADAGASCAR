import { PgBoss } from "pg-boss";
import { INGESTION_QUEUES, type CatchUpJob, type IngestSubmissionJob, type IngestSubmissionRefJob, type ReconcileJob, type ReprocessJob, type SchemaSyncJob } from "@mdp/shared";

/**
 * Producer side of the ingestion queues (pg-boss, stored in PostgreSQL). Used by the web process (webhook, "run catch-up
 * now") through a send-only client, and by the worker itself.
 */

export const SUBMISSION_RETRY_LIMIT = 5;

/**
 * pg-boss expiry of the long-running KoBo pulls. A run stops by itself well before (see RUN_BUDGET_SHARE in catchup.ts)
 * and saves its progress, so an expiry never throws away the work done.
 */
export const KOBO_PULL_EXPIRE_SECONDS = 3600;

/**
 * pg-boss priority of a webhook body stored without exclusion (form unknown or not mapped yet, ADR-0027): fetched
 * before the ordinary submissions so that the raw row leaves the inbox table first. Higher numbers run first.
 */
export const UNPROTECTED_INBOX_PRIORITY = 10;

export interface JobSender {
  send(name: string, data: object, options?: { singletonKey?: string; startAfter?: number; priority?: number }): Promise<string | null>;
}

const QUEUE_OPTIONS: Record<string, { retryLimit: number; retryDelay: number; retryBackoff: boolean; expireInSeconds?: number }> = {
  [INGESTION_QUEUES.submission]: { retryLimit: SUBMISSION_RETRY_LIMIT, retryDelay: 30, retryBackoff: true },
  [INGESTION_QUEUES.inboxPurge]: { retryLimit: 0, retryDelay: 0, retryBackoff: false },
  // The next hourly run sends what a failed run did not: no retry, no duplicate (dedupe keys of the gateway).
  [INGESTION_QUEUES.quarantineWatch]: { retryLimit: 0, retryDelay: 0, retryBackoff: false },
  [INGESTION_QUEUES.catchUp]: { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: KOBO_PULL_EXPIRE_SECONDS },
  // Failures are journaled and counted by the run itself; the next periodic tick retries.
  [INGESTION_QUEUES.reconcile]: { retryLimit: 0, retryDelay: 0, retryBackoff: false, expireInSeconds: KOBO_PULL_EXPIRE_SECONDS },
  [INGESTION_QUEUES.schemaSync]: { retryLimit: 3, retryDelay: 60, retryBackoff: true },
  [INGESTION_QUEUES.reprocess]: { retryLimit: 1, retryDelay: 60, retryBackoff: false, expireInSeconds: 6 * 3600 },
  [INGESTION_QUEUES.catchUpTick]: { retryLimit: 0, retryDelay: 0, retryBackoff: false },
  [INGESTION_QUEUES.partitions]: { retryLimit: 2, retryDelay: 60, retryBackoff: false },
  [INGESTION_QUEUES.notification]: { retryLimit: 5, retryDelay: 60, retryBackoff: true },
};

/** Creates every queue (idempotent). */
export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const [name, options] of Object.entries(QUEUE_OPTIONS)) await boss.createQueue(name, options);
}

const globalForBoss = globalThis as unknown as { __mdpIngestionBoss?: Promise<PgBoss> };

/** Process-wide send-only client for the web app: no supervision, no scheduling. */
export function getSendOnlyBoss(connectionString: string = process.env.DATABASE_URL ?? ""): Promise<PgBoss> {
  if (!globalForBoss.__mdpIngestionBoss) {
    if (!connectionString) return Promise.reject(new Error("DATABASE_URL is not set"));
    const boss = new PgBoss({ connectionString, application_name: "mdp-web-enqueue", supervise: false, schedule: false, max: 3 });
    boss.on("error", () => undefined);
    globalForBoss.__mdpIngestionBoss = boss
      .start()
      .then(async () => {
        await ensureQueues(boss);
        return boss;
      })
      .catch((err) => {
        delete globalForBoss.__mdpIngestionBoss;
        throw err;
      });
  }
  return globalForBoss.__mdpIngestionBoss;
}

export async function defaultSender(): Promise<JobSender> {
  const boss = await getSendOnlyBoss();
  return { send: (name, data, options) => boss.send(name, data, options ?? {}) };
}

/**
 * Enqueue one submission; the KoBo UUID is the singleton key so a queued duplicate collapses (the DB key guards the rest).
 * The webhook enqueues a reference to the inbox row (IngestSubmissionRefJob); a job with the payload itself is still
 * accepted by the worker (jobs queued before 0078).
 */
export function enqueueSubmission(
  sender: JobSender,
  job: IngestSubmissionJob | IngestSubmissionRefJob,
  koboUuid: string,
  options: { priority?: number | undefined } = {},
): Promise<string | null> {
  return sender.send(INGESTION_QUEUES.submission, job, { singletonKey: koboUuid, ...(options.priority !== undefined ? { priority: options.priority } : {}) });
}
export function enqueueCatchUp(sender: JobSender, job: CatchUpJob): Promise<string | null> {
  return sender.send(INGESTION_QUEUES.catchUp, job, { singletonKey: `${job.countryId}:${job.formId ?? "all"}:${job.mode}` });
}
export function enqueueReconcile(sender: JobSender, job: ReconcileJob): Promise<string | null> {
  return sender.send(INGESTION_QUEUES.reconcile, job, { singletonKey: `${job.countryId}:${job.formId ?? "all"}` });
}
export function enqueueSchemaSync(sender: JobSender, job: SchemaSyncJob): Promise<string | null> {
  return sender.send(INGESTION_QUEUES.schemaSync, job, { singletonKey: `${job.countryId}:${job.formId ?? "all"}` });
}
export function enqueueReprocess(sender: JobSender, job: ReprocessJob): Promise<string | null> {
  return sender.send(INGESTION_QUEUES.reprocess, job, { singletonKey: job.formId });
}
