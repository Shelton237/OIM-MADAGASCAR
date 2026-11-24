import type { PgBoss } from "pg-boss";
import {
  activeUsersByEmail,
  enqueueNotification,
  escalateAlerts,
  runNotificationDispatch,
  runScheduledBatching,
  type ChannelAdapter,
  type Db,
  type GatewayRecipient,
  type LookupAll,
} from "@mdp/db";
import { INGESTION_QUEUES, type IngestionAlertJob } from "@mdp/shared";
import { EmailSender, smtpConfigFromEnv } from "./channels";
import { buildAdapters } from "./gateway/adapters";

/** pg-boss queue of the notification gateway's dispatcher (ADR-0021): every message of every producer. */
export const NOTIFICATION_QUEUE = "core.notifications.dispatch";
/** pg-boss queue attaching unbatched submissions to their batch (docs/api/workflow.md "Automatic batching"). */
export const BATCHING_QUEUE = "core.datasets.batch";
/**
 * Queue written by the ingestion domain when KoBo keeps failing (R-KB-6). Its consumer hands the alert over to the
 * gateway's outbox, so ingestion failures follow the same channels, preferences and retries as every other message.
 * Same options as the ingestion domain declares (apps/worker/ingestion/src/queue.ts).
 */
export const INGESTION_ALERT_QUEUE = INGESTION_QUEUES.notification;
const INGESTION_ALERT_QUEUE_OPTIONS = { retryLimit: 5, retryDelay: 60, retryBackoff: true };

/** Default schedule of the batching job: every 15 minutes. Override with DATASET_BATCHING_CRON. */
export const DEFAULT_BATCHING_CRON = "*/15 * * * *";

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

/** Data of a batching job sent on demand: one project only, `force` ignores the rule's `autoCreate`. */
export interface BatchingJobData {
  projectId?: string;
  force?: boolean;
}

/**
 * Channel adapters: e-mail when SMTP_HOST is set, the HTTP channels always (inert until configured in the console).
 * The HTTP channels go through the outbound guard (ALLOW_INSECURE_OUTBOUND and OUTBOUND_ALLOWED_PRIVATE_HOSTS read
 * from `env`); `opts.lookup` replaces the system resolver in tests.
 */
export function buildChannelAdapters(env: Record<string, string | undefined> = process.env, opts: { lookup?: LookupAll } = {}): ChannelAdapter[] {
  const baseUrl = env.APP_BASE_URL ?? "http://localhost:3000";
  const smtp = smtpConfigFromEnv(env);
  return buildAdapters({ email: smtp ? new EmailSender(smtp, baseUrl) : null, baseUrl, lookup: opts.lookup, env });
}

/**
 * Recipients of an ingestion alert: an address that belongs to an active user of the country becomes that user (their
 * preferences and phone channels apply), any other address stays an external e-mail recipient.
 */
export function ingestionRecipients(to: readonly string[], users: readonly { id: string; email: string }[]): GatewayRecipient[] {
  const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
  const seen = new Set<string>();
  const out: GatewayRecipient[] = [];
  for (const raw of to) {
    const address = raw.trim();
    const key = address.toLowerCase();
    if (!address || seen.has(key)) continue;
    seen.add(key);
    const userId = byEmail.get(key);
    out.push(userId ? { kind: "user", userId } : { kind: "email", address });
  }
  return out;
}

/** Hands one ingestion alert over to the outbox; idempotent per pg-boss job (a retried job queues nothing twice). */
export async function queueIngestionAlert(db: Db, job: IngestionAlertJob, jobId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const users = await activeUsersByEmail(tx, job.countryId, job.to);
    return enqueueNotification(tx, {
      source: "ingestion",
      event: "ingestion_failure",
      countryId: job.countryId,
      recipients: ingestionRecipients(job.to, users),
      payload: { subject: job.subject, text: job.text, formId: job.formId ?? null, consecutiveFailures: job.consecutiveFailures, link: "/admin/kobo" },
      dedupeKey: `ingestion:${jobId}`,
    });
  });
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

/** One pass of the gateway: escalations first (they queue messages), then delivery. Exported for tests. */
export async function handleNotificationTick(db: Db, adapters: readonly ChannelAdapter[], log: Log, env: Record<string, string | undefined> = process.env): Promise<void> {
  const esc = await escalateAlerts(db);
  if (esc.escalated) log("info", "alerts escalated", { ...esc });
  if (!adapters.some((a) => a.channel === "email")) log("warn", "no e-mail channel configured (SMTP_HOST empty); e-mail messages stay queued");
  const res = await runNotificationDispatch(db, adapters, { baseUrl: env.APP_BASE_URL });
  // Counters only: never a recipient, an address or a message body.
  if (res.claimed) log("info", "notifications dispatched", { ...res });
}

/**
 * Registers the backend-core jobs. The notification job runs every minute (pg-boss schedule); concurrent workers are safe
 * because the outbox is claimed with FOR UPDATE SKIP LOCKED and released before any network call. The batching job runs
 * on its schedule and on demand (`boss.send(BATCHING_QUEUE, { projectId })`); concurrent runs are serialised per project.
 */
export async function registerCoreJobs(
  boss: PgBoss,
  db: Db,
  log: Log,
  adapters: ChannelAdapter[] = buildChannelAdapters(),
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  await boss.createQueue(NOTIFICATION_QUEUE);
  await boss.work(NOTIFICATION_QUEUE, async () => {
    await handleNotificationTick(db, adapters, log, env);
  });
  await boss.schedule(NOTIFICATION_QUEUE, "* * * * *");

  await boss.createQueue(INGESTION_ALERT_QUEUE, INGESTION_ALERT_QUEUE_OPTIONS);
  await boss.work<IngestionAlertJob>(INGESTION_ALERT_QUEUE, async (jobs) => {
    for (const job of jobs) {
      const n = await queueIngestionAlert(db, job.data, job.id);
      log("info", "ingestion alert queued", { countryId: job.data.countryId, messages: n, consecutiveFailures: job.data.consecutiveFailures });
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
