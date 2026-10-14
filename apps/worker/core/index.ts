import type { PgBoss } from "pg-boss";
import { dispatchNotifications, runScheduledBatching, type Db } from "@mdp/db";
import { INGESTION_QUEUES, type IngestionAlertJob, type NotificationSender } from "@mdp/shared";
import { EmailSender, smtpConfigFromEnv } from "./channels";

/** pg-boss queue draining the notification outbox (R-VW-6). */
export const NOTIFICATION_QUEUE = "core.notifications.dispatch";
/** pg-boss queue attaching unbatched submissions to their batch (docs/api/workflow.md "Automatic batching"). */
export const BATCHING_QUEUE = "core.datasets.batch";
/**
 * Queue of e-mails already rendered by their producer (ingestion failure alerts, R-KB-6). Same options as the
 * ingestion domain declares (apps/worker/ingestion/src/queue.ts): pg-boss retries with back-off when sending fails.
 */
export const INGESTION_ALERT_QUEUE = INGESTION_QUEUES.notification;
const INGESTION_ALERT_QUEUE_OPTIONS = { retryLimit: 5, retryDelay: 60, retryBackoff: true };

/** Sends one ingestion alert; throws when no e-mail channel is configured so that pg-boss keeps and retries the job. */
export async function deliverIngestionAlert(job: IngestionAlertJob, senders: NotificationSender[]): Promise<void> {
  const email = senders.find((s): s is EmailSender => s instanceof EmailSender);
  if (!email) throw new Error("no e-mail channel configured (SMTP_HOST empty): ingestion alert kept in queue");
  await email.sendRaw({ to: job.to, subject: job.subject, text: job.text });
}

/** Default schedule of the batching job: every 15 minutes. Override with DATASET_BATCHING_CRON. */
export const DEFAULT_BATCHING_CRON = "*/15 * * * *";

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

/** Data of a batching job sent on demand: one project only, `force` ignores the rule's `autoCreate`. */
export interface BatchingJobData {
  projectId?: string;
  force?: boolean;
}

/** Senders for the channels that are configured in the environment. */
export function buildSenders(env: Record<string, string | undefined> = process.env): NotificationSender[] {
  const smtp = smtpConfigFromEnv(env);
  return smtp ? [new EmailSender(smtp, env.APP_BASE_URL ?? "http://localhost:3000")] : [];
}

/** Cron of the batching job from the environment; unset or empty gives the default, "off" disables the schedule (on-demand jobs still run). */
export function batchingCron(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.DATASET_BATCHING_CRON?.trim();
  if (value === undefined || value === "") return DEFAULT_BATCHING_CRON;
  return value.toLowerCase() === "off" ? null : value;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keeps only well-formed job data (a job may be sent by hand with `boss.send`). */
export function batchingJobOptions(data: unknown): BatchingJobData {
  const d = (data ?? {}) as { projectId?: unknown; force?: unknown };
  return {
    ...(typeof d.projectId === "string" && UUID_RE.test(d.projectId) ? { projectId: d.projectId } : {}),
    ...(d.force === true ? { force: true } : {}),
  };
}

/** Runs one batching job and logs what changed. Exported for tests. */
export async function handleBatchingJob(db: Db, log: Log, data: unknown): Promise<void> {
  const opts = batchingJobOptions(data);
  const { results, errors } = await runScheduledBatching(db, opts);
  for (const r of results) {
    if (r.attached || r.created.length) {
      log("info", "submissions batched", { projectId: r.projectId, attached: r.attached, created: r.created.map((c) => c.code), datasets: r.datasets });
    }
  }
  for (const e of errors) log("error", "batching failed", { projectId: e.projectId, err: e.message });
}

/**
 * Registers the backend-core jobs. The notification job runs every minute (pg-boss schedule); concurrent workers are safe
 * because the outbox is claimed with FOR UPDATE SKIP LOCKED. The batching job runs on its schedule and on demand
 * (`boss.send(BATCHING_QUEUE, { projectId })`); concurrent runs are serialised per project by an advisory lock.
 */
export async function registerCoreJobs(
  boss: PgBoss,
  db: Db,
  log: Log,
  senders: NotificationSender[] = buildSenders(),
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  await boss.createQueue(NOTIFICATION_QUEUE);
  await boss.work(NOTIFICATION_QUEUE, async () => {
    if (!senders.length) {
      log("warn", "no notification channel configured (SMTP_HOST empty); messages stay queued");
      return;
    }
    const res = await dispatchNotifications(db, senders);
    if (res.sent || res.failed || res.retrying) log("info", "notifications dispatched", { ...res });
  });
  await boss.schedule(NOTIFICATION_QUEUE, "* * * * *");

  // Ingestion failure alerts were queued here with no consumer: nobody was told when KoBo kept failing.
  await boss.createQueue(INGESTION_ALERT_QUEUE, INGESTION_ALERT_QUEUE_OPTIONS);
  await boss.work<IngestionAlertJob>(INGESTION_ALERT_QUEUE, async (jobs) => {
    for (const job of jobs) {
      await deliverIngestionAlert(job.data, senders);
      log("info", "ingestion alert sent", { countryId: job.data.countryId, recipients: job.data.to.length, consecutiveFailures: job.data.consecutiveFailures });
    }
  });

  await boss.createQueue(BATCHING_QUEUE);
  await boss.work<BatchingJobData>(BATCHING_QUEUE, async (jobs) => {
    for (const job of jobs) await handleBatchingJob(db, log, job.data);
  });
  const cron = batchingCron(env);
  if (cron) await boss.schedule(BATCHING_QUEUE, cron);
  else await boss.unschedule(BATCHING_QUEUE);
}
