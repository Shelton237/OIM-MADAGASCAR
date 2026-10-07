import type { PgBoss } from "pg-boss";
import { dispatchNotifications, type Db } from "@mdp/db";
import type { NotificationSender } from "@mdp/shared";
import { EmailSender, smtpConfigFromEnv } from "./channels";

/** pg-boss queue draining the notification outbox (R-VW-6). */
export const NOTIFICATION_QUEUE = "core.notifications.dispatch";

type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

/** Senders for the channels that are configured in the environment. */
export function buildSenders(env: Record<string, string | undefined> = process.env): NotificationSender[] {
  const smtp = smtpConfigFromEnv(env);
  return smtp ? [new EmailSender(smtp, env.APP_BASE_URL ?? "http://localhost:3000")] : [];
}

/**
 * Registers the backend-core jobs. The job runs every minute (pg-boss schedule); concurrent workers are safe
 * because the outbox is claimed with FOR UPDATE SKIP LOCKED.
 */
export async function registerCoreJobs(boss: PgBoss, db: Db, log: Log, senders: NotificationSender[] = buildSenders()): Promise<void> {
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
}
