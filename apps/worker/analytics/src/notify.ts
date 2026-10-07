import { sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import type { Executor } from "@mdp/db";
import type { LocalizedText, NotificationChannelName, Severity } from "@mdp/shared";
import { rows } from "./source";

/**
 * Notification layer, abstracted per channel (R-AL-7). The alert engine only writes rows in `alert_notifications`
 * (channel key + address + payload); a channel implementation delivers them. E-mail is the Phase 1 channel.
 * Adding WhatsApp = a new NotificationChannel registered under "whatsapp" and the key added to
 * NOTIFICATION_CHANNELS in @mdp/shared; neither the evaluation nor the outbox changes.
 */

export interface AlertNotificationPayload {
  thresholdName: string;
  indicatorName: LocalizedText;
  unit: LocalizedText | null;
  targetName: string | null;
  targetLevel: string;
  ruleType: "absolute" | "relative";
  value: number | null;
  baseline: number | null;
  changePct: number | null;
  windowStart: string;
  windowEnd: string;
  severity: Severity;
  link: string;
}

export interface NotificationMessage {
  alertId: string;
  projectId: string;
  kind: "raised" | "repeated";
  address: string;
  payload: AlertNotificationPayload;
}

export interface NotificationChannel {
  readonly name: string;
  /** Delivers one message; throws to request a retry. */
  send(message: NotificationMessage): Promise<void>;
}

export class ChannelRegistry {
  private readonly channels = new Map<string, NotificationChannel>();
  register(channel: NotificationChannel): this {
    this.channels.set(channel.name, channel);
    return this;
  }
  get(name: string): NotificationChannel | undefined {
    return this.channels.get(name);
  }
  names(): string[] {
    return [...this.channels.keys()];
  }
}

// ------------------------------------------------------------------ e-mail

export interface MailTransport {
  send(mail: { from: string; to: string; subject: string; text: string }): Promise<void>;
}

const fmt = (n: number | null) => (n === null ? "-" : new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n));

/** Subject and body in French and English (recipient lists are not tied to a user locale). Aggregates only. */
export function renderAlertEmail(m: NotificationMessage): { subject: string; text: string } {
  const p = m.payload;
  const where = p.targetName ?? "National";
  const sev = p.severity === "critical" ? "CRITIQUE / CRITICAL" : "Alerte / Alert";
  const name = p.indicatorName.fr;
  const nameEn = p.indicatorName.en ?? p.indicatorName.fr;
  const change = p.ruleType === "relative" && p.changePct !== null ? ` (${p.changePct >= 0 ? "+" : ""}${fmt(p.changePct)} %)` : "";
  const prefix = m.kind === "repeated" ? "[Rappel / Reminder] " : "";
  const subject = `${prefix}[${sev}] ${name} - ${where}`;
  const text = [
    `${prefix}Seuil dépassé : ${p.thresholdName}`,
    `Indicateur : ${name} - ${where}`,
    `Valeur : ${fmt(p.value)}${change}${p.baseline !== null ? `, période précédente : ${fmt(p.baseline)}` : ""}`,
    `Période : ${p.windowStart} au ${p.windowEnd}`,
    "",
    `${prefix}Threshold exceeded: ${p.thresholdName}`,
    `Indicator: ${nameEn} - ${where}`,
    `Value: ${fmt(p.value)}${change}${p.baseline !== null ? `, previous period: ${fmt(p.baseline)}` : ""}`,
    `Period: ${p.windowStart} to ${p.windowEnd}`,
    "",
    p.link,
    "",
    "Données provisoires possibles / Data may be provisional.",
  ].join("\n");
  return { subject, text };
}

export class EmailChannel implements NotificationChannel {
  readonly name: NotificationChannelName = "email";
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
  ) {}
  async send(message: NotificationMessage): Promise<void> {
    const { subject, text } = renderAlertEmail(message);
    await this.transport.send({ from: this.from, to: message.address, subject, text });
  }
}

/** SMTP transport from SMTP_* variables; null when SMTP_HOST is not configured (e-mail then stays queued). */
export function smtpTransportFromEnv(env: Record<string, string | undefined> = process.env): { transport: MailTransport; from: string } | null {
  if (!env.SMTP_HOST) return null;
  const port = Number(env.SMTP_PORT ?? 587);
  const t = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } : undefined,
  });
  return {
    from: env.SMTP_FROM ?? env.SMTP_USER ?? "no-reply@localhost",
    transport: {
      async send(mail) {
        await t.sendMail(mail);
      },
    },
  };
}

// -------------------------------------------------------------- dispatcher

export interface DispatchResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  /** Rows left pending because no channel is registered for them. */
  skipped: number;
}

const BACKOFF_MINUTES = [1, 5, 15, 60, 240];

/**
 * Delivers due outbox rows. Rows are leased (attempt counted, next attempt pushed back) before sending, so two
 * workers never send the same row; a crash leaves the row to be retried after the lease.
 */
export async function dispatchNotifications(
  db: Executor,
  registry: ChannelRegistry,
  opts: { batch?: number; maxAttempts?: number } = {},
): Promise<DispatchResult> {
  const maxAttempts = opts.maxAttempts ?? 5;
  const names = registry.names();
  const result: DispatchResult = { claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0 };
  if (names.length === 0) return result;
  const claimed = await rows<{ id: string; alert_id: string; project_id: string; channel: string; address: string; kind: "raised" | "repeated"; payload: AlertNotificationPayload; attempts: number }>(
    db,
    sql`UPDATE alert_notifications SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
        WHERE id IN (SELECT id FROM alert_notifications WHERE status = 'pending' AND next_attempt_at <= now() AND channel = ANY(${sql.raw(`ARRAY[${names.map((n) => `'${n.replace(/[^a-z0-9_]/g, "")}'`).join(",")}]::text[]`)})
                     ORDER BY next_attempt_at, id LIMIT ${opts.batch ?? 50} FOR UPDATE SKIP LOCKED)
        RETURNING id, alert_id, project_id, channel, address, kind, payload, attempts`,
  );
  result.claimed = claimed.length;
  for (const n of claimed) {
    const channel = registry.get(n.channel);
    if (!channel) {
      result.skipped++;
      continue;
    }
    try {
      await channel.send({ alertId: n.alert_id, projectId: n.project_id, kind: n.kind, address: n.address, payload: n.payload });
      await db.execute(sql`UPDATE alert_notifications SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = ${n.id}`);
      result.sent++;
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (Number(n.attempts) >= maxAttempts) {
        await db.execute(sql`UPDATE alert_notifications SET status = 'failed', last_error = ${message} WHERE id = ${n.id}`);
        result.failed++;
      } else {
        const wait = BACKOFF_MINUTES[Math.min(Number(n.attempts) - 1, BACKOFF_MINUTES.length - 1)] as number;
        await db.execute(sql`UPDATE alert_notifications SET last_error = ${message}, next_attempt_at = now() + make_interval(mins => ${wait}) WHERE id = ${n.id}`);
        result.retried++;
      }
    }
  }
  return result;
}
