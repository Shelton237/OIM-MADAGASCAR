import { sql } from "drizzle-orm";
import {
  CONTACT_CHANNELS,
  nextFallback,
  quietWindow,
  type ContactChannel,
  type GatewayChannel,
  type GatewayEvent,
  type NotificationPriority,
  type NotificationSource,
  type UserChannel,
} from "@mdp/shared";
import type { Db, Executor } from "./client";
import { channelUsage, loadDispatchConfig, type DispatchChannelConfig } from "./notification-channels";
import { contactAddress, createAckToken } from "./notification-contacts";
import { enqueueNotification, getNotificationSettings } from "./notifications";
import { openSecret } from "./secrets";

/**
 * Dispatcher of the notification gateway (ADR-0021), run by one worker job (apps/worker/core).
 *
 * Two phases, so that no row lock is held during a network call:
 *  1. claim: one UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING sets `sending`, a lease and the
 *     attempt number, and commits at once;
 *  2. send each message without any transaction, then record the outcome with an UPDATE fenced on (status, attempts):
 *     a worker whose lease expired cannot overwrite the result of the worker that took over.
 * A row whose lease expires (crashed worker) is claimed again. Delivery is at-least-once.
 *
 * Policies applied per message: user and contact availability, quiet hours (deferred unless critical), digests
 * (rows of the same user and channel due together become one message), monthly cost cap (stop, alert the
 * administrators once per month by e-mail), fallback chain whatsapp -> sms -> email for critical messages to a user.
 */

export const NOTIFICATION_MAX_ATTEMPTS = 5;
export const NOTIFICATION_LEASE_MINUTES = 5;

export interface OutboundMessage {
  outboxIds: number[];
  source: NotificationSource;
  event: GatewayEvent;
  channel: GatewayChannel;
  priority: NotificationPriority;
  locale: "fr" | "en";
  recipient: { userId: string | null; name: string | null; email: string | null; phone: string | null };
  payload: Record<string, unknown>;
  /** Absolute deep link. */
  link: string;
  /** Single-use acknowledgement link of an alert, for a user recipient. */
  ackLink: string | null;
  /** Several events grouped (digest); `payload`/`link` are those of the first one. */
  digest: { event: GatewayEvent; payload: Record<string, unknown>; link: string }[] | null;
  /** Decrypted one-time code (contact verification only). */
  code: string | null;
}

export interface SendResult {
  providerMessageId?: string | null;
  costUnits?: number | null;
  providerStatus?: string | null;
}

/** A channel implementation (apps/worker/core/gateway). Throws DeliveryError (or any error: retried). */
export interface ChannelAdapter {
  readonly channel: GatewayChannel;
  /** Providers of `notification_channels` it handles ("smtp" for e-mail). */
  readonly providers: readonly string[];
  send(message: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult>;
  /** Cost units of a message before sending (monthly cap). Default 1. */
  estimateCost?(message: OutboundMessage, config: DispatchChannelConfig): number;
}

export class DeliveryError extends Error {
  constructor(
    message: string,
    /** Retrying cannot help (refused number, invalid template, 4xx other than 429). */
    readonly permanent = false,
    readonly code?: string,
  ) {
    super(message);
    this.name = "DeliveryError";
  }
}

export interface DispatchOptions {
  now?: Date;
  batchSize?: number;
  baseUrl?: string;
  maxAttempts?: number;
}

export interface DispatchStats {
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
  deferred: number;
  cancelled: number;
  fallbacks: number;
}

type ClaimedRow = {
  id: string;
  country_id: string;
  project_id: string | null;
  user_id: string | null;
  channel: GatewayChannel;
  event: GatewayEvent;
  source: NotificationSource;
  priority: NotificationPriority;
  payload: Record<string, unknown>;
  attempts: number;
  recipient_contact: { kind: string; address?: string; channelId?: string } | null;
  alert_id: string | null;
  channel_id: string | null;
  digest: string | null;
  dedupe_key: string | null;
};

const iso = (d: Date) => d.toISOString();

/**
 * Phase 1: claims due rows (and rows whose lease expired) of the channels that have an adapter, and commits
 * immediately. Rows of a channel without adapter (e-mail while SMTP_HOST is empty) stay queued.
 */
export async function claimNotifications(db: Executor, now: Date, batchSize: number, channels: readonly string[]): Promise<ClaimedRow[]> {
  if (!channels.length) return [];
  const res = await db.execute<ClaimedRow>(sql`
    UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1,
      lease_until = ${iso(now)}::timestamptz + make_interval(mins => ${NOTIFICATION_LEASE_MINUTES})
    WHERE id IN (
      SELECT id FROM notification_outbox
      WHERE ((status = 'pending' AND next_attempt_at <= ${iso(now)}::timestamptz)
          OR (status = 'sending' AND lease_until < ${iso(now)}::timestamptz))
        AND channel IN (${sql.join(
          channels.map((c) => sql`${c}`),
          sql`, `,
        )})
      ORDER BY (priority = 'critical') DESC, next_attempt_at, id
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, country_id, project_id, user_id, channel, event, source, priority, payload, attempts, recipient_contact, alert_id, channel_id, digest, dedupe_key`);
  return res.rows.map((r) => ({ ...r, id: String(r.id), attempts: Number(r.attempts) }));
}

/** Fenced update: applies only if the row is still ours (same claim). */
async function finish(db: Executor, row: ClaimedRow, set: ReturnType<typeof sql>): Promise<boolean> {
  const r = await db.execute(sql`UPDATE notification_outbox SET ${set}, lease_until = NULL WHERE id = ${row.id} AND status = 'sending' AND attempts = ${row.attempts}`);
  return (r.rowCount ?? 0) > 0;
}

const markSent = (db: Executor, row: ClaimedRow, now: Date, result: SendResult, configId: string | null, cost: number | null) =>
  finish(
    db,
    row,
    sql`status = 'sent', sent_at = ${iso(now)}::timestamptz, last_error = NULL, provider_message_id = ${result.providerMessageId ?? null},
        provider_status = ${result.providerStatus ?? null}, cost_units = ${cost}, channel_id = COALESCE(${configId}::uuid, channel_id)`,
  );

const markCancelled = (db: Executor, row: ClaimedRow, reason: string) => finish(db, row, sql`status = 'cancelled', last_error = ${reason}`);

/** Deferral does not count as an attempt. */
const markDeferred = (db: Executor, row: ClaimedRow, until: Date, reason: string) =>
  finish(db, row, sql`status = 'pending', attempts = attempts - 1, next_attempt_at = ${iso(until)}::timestamptz, last_error = ${reason}`);

/** Critical message to a user: the next channel of the chain takes over (once per channel, thanks to the dedupe key). */
async function fallback(
  db: Db,
  row: ClaimedRow,
  reason: string,
  now: Date,
  origin: string = row.id,
  siblingPrefix: string | null = row.dedupe_key?.match(/^(.*\|u:[0-9a-f-]+\|)(whatsapp|sms|email)$/)?.[1] ?? null,
): Promise<boolean> {
  if (row.priority !== "critical" || !row.user_id) return false;
  const next = nextFallback(row.channel);
  if (!next) return false;
  // The same event already queued for this user on the next channel (both channels chosen): that row carries on.
  if (siblingPrefix) {
    const exists = await db.execute(sql`SELECT 1 FROM notification_outbox WHERE dedupe_key = ${`${siblingPrefix}${next}`}`);
    if (exists.rows.length) return false;
  }
  const dedupeKey = `fallback:${row.dedupe_key ?? row.id}`;
  const queued = await db.transaction((tx) =>
    enqueueNotification(tx, {
      source: row.source,
      event: row.event,
      countryId: row.country_id,
      projectId: row.project_id,
      alertId: row.alert_id,
      priority: "critical",
      recipients: [{ kind: "user", userId: row.user_id as string }],
      // Forcing a contact channel still requires a usable number; e-mail always is.
      channels: [next] as UserChannel[],
      forceChannels: true,
      payload: row.payload as Record<string, unknown> & { link: string },
      dedupeKey,
      now,
    }),
  );
  if (queued) {
    await db.execute(sql`UPDATE notification_outbox SET fallback_of = ${origin} WHERE dedupe_key = ${`${dedupeKey}|u:${row.user_id}|${next}`}`);
    return true;
  }
  // The next channel is not usable for this user (no number): try the one after.
  return fallback(db, { ...row, channel: next, dedupe_key: `${row.dedupe_key ?? row.id}>${next}` }, reason, now, origin, siblingPrefix);
}

async function alertAdministratorsOfCap(db: Db, row: ClaimedRow, config: DispatchChannelConfig, used: number, now: Date): Promise<void> {
  await db.transaction((tx) =>
    enqueueNotification(tx, {
      source: "system",
      event: "channel_cap_reached",
      countryId: row.country_id,
      priority: "critical",
      recipients: [{ kind: "administrators" }],
      channels: ["email"],
      forceChannels: true,
      payload: { link: "/admin/notifications", channel: config.channel, provider: config.provider, capUnits: config.monthlyCapUnits ?? 0, usedUnits: used },
      dedupeKey: `cap:${config.id}:${now.toISOString().slice(0, 7)}`,
      now,
    }),
  );
}

type UserRow = {
  id: string;
  name: string;
  email: string;
  locale: string;
  status: string;
};

async function loadUser(db: Executor, id: string): Promise<UserRow | null> {
  const r = await db.execute<UserRow>(sql`SELECT id, name, email, locale, status FROM users WHERE id = ${id}::uuid`);
  return r.rows[0] ?? null;
}

const absolute = (link: unknown, base: string) => {
  try {
    return new URL(typeof link === "string" && link ? link : "/", base).toString();
  } catch {
    return base;
  }
};

/** Runs one dispatch pass. Safe to run concurrently (SKIP LOCKED claims, fenced updates). */
export async function runNotificationDispatch(db: Db, adapters: readonly ChannelAdapter[], opts: DispatchOptions = {}): Promise<DispatchStats> {
  const now = opts.now ?? new Date();
  const base = opts.baseUrl ?? process.env.APP_BASE_URL ?? "http://localhost:3000";
  const maxAttempts = opts.maxAttempts ?? NOTIFICATION_MAX_ATTEMPTS;
  const stats: DispatchStats = { claimed: 0, sent: 0, retrying: 0, failed: 0, deferred: 0, cancelled: 0, fallbacks: 0 };

  const claimed = await claimNotifications(db, now, opts.batchSize ?? 50, [...new Set(adapters.map((a) => a.channel))]);
  stats.claimed = claimed.length;
  if (!claimed.length) return stats;

  // Digest rows of the same user and channel, due together, become one message.
  const groups: ClaimedRow[][] = [];
  const byDigest = new Map<string, ClaimedRow[]>();
  for (const row of claimed) {
    if (row.digest && row.user_id) {
      const k = `${row.user_id}|${row.channel}`;
      const g = byDigest.get(k);
      if (g) g.push(row);
      else {
        const list = [row];
        byDigest.set(k, list);
        groups.push(list);
      }
    } else groups.push([row]);
  }

  const tzCache = new Map<string, string>();
  for (const group of groups) {
    const head = group[0] as ClaimedRow;
    const all = (fn: (r: ClaimedRow) => Promise<unknown>) => Promise.all(group.map(fn));
    try {
      // -- recipient
      const user = head.user_id ? await loadUser(db, head.user_id) : null;
      if (head.user_id && (!user || user.status !== "active")) {
        await all((r) => markCancelled(db, r, "recipient_unavailable"));
        stats.cancelled += group.length;
        continue;
      }

      // -- channel configuration and adapter
      const config = await loadDispatchConfig(db, head.country_id, head.channel, head.channel_id ?? head.recipient_contact?.channelId ?? null);
      const adapter = config ? adapters.find((a) => a.channel === head.channel && a.providers.includes(config.provider)) : undefined;
      let phone: string | null = null;
      let unavailable: string | null = !config ? "channel_not_configured" : !adapter ? "no_adapter" : null;
      if (!unavailable && (CONTACT_CHANNELS as readonly string[]).includes(head.channel)) {
        phone = head.user_id ? await contactAddress(db, head.user_id, head.channel as ContactChannel, { allowUnverified: head.event === "contact_verification" }) : null;
        if (!phone) unavailable = "no_verified_contact";
      }
      const email = head.channel === "email" ? (user?.email ?? (head.recipient_contact?.kind === "email" ? (head.recipient_contact.address ?? null) : null)) : null;
      if (!unavailable && head.channel === "email" && !email) unavailable = "no_address";
      if (unavailable || !config || !adapter) {
        await all((r) => markCancelled(db, r, unavailable ?? "unavailable"));
        stats.cancelled += group.length;
        for (const r of group) if (await fallback(db, r, unavailable ?? "unavailable", now)) stats.fallbacks++;
        continue;
      }

      // -- quiet hours (critical messages go through)
      if (head.priority !== "critical") {
        const q = quietWindow(now, config.quietHours);
        if (q.quiet) {
          await all((r) => markDeferred(db, r, q.endsAt, "quiet_hours"));
          stats.deferred += group.length;
          continue;
        }
      }

      // -- message
      const locale = user?.locale === "en" ? "en" : "fr";
      const ackLink =
        head.alert_id && head.user_id && head.source === "alert" && group.length === 1
          ? `${base.replace(/\/$/, "")}/a/${await createAckToken(db, { alertId: head.alert_id, userId: head.user_id, outboxId: Number(head.id), now })}`
          : null;
      const codeEncrypted = head.event === "contact_verification" ? head.payload.codeEncrypted : null;
      const message: OutboundMessage = {
        outboxIds: group.map((r) => Number(r.id)),
        source: head.source,
        event: head.event,
        channel: head.channel,
        priority: head.priority,
        locale,
        recipient: { userId: user?.id ?? null, name: user?.name ?? null, email, phone },
        payload: head.event === "contact_verification" ? { link: head.payload.link } : head.payload,
        link: absolute(head.payload.link, base),
        ackLink,
        digest: group.length > 1 || head.digest ? group.map((r) => ({ event: r.event, payload: r.payload, link: absolute(r.payload.link, base) })) : null,
        code: typeof codeEncrypted === "string" ? openSecret(codeEncrypted) : null,
      };

      // -- monthly cap
      let cost: number | null = null;
      if (config.id) {
        cost = adapter.estimateCost ? adapter.estimateCost(message, config) : 1;
        if (config.monthlyCapUnits !== null) {
          const tz: string = tzCache.get(head.country_id) ?? (await getNotificationSettings(db, head.country_id)).timezone;
          tzCache.set(head.country_id, tz);
          const used = (await channelUsage(db, config.id, tz, now)).units;
          if (used + cost > config.monthlyCapUnits) {
            await all((r) => markCancelled(db, r, "monthly_cap_reached"));
            stats.cancelled += group.length;
            await alertAdministratorsOfCap(db, head, config, used, now);
            for (const r of group) if (await fallback(db, r, "monthly_cap_reached", now)) stats.fallbacks++;
            continue;
          }
        }
      }

      // -- send: no transaction, no lock held
      try {
        const result = await adapter.send(message, config);
        const finalCost = result.costUnits ?? cost;
        await Promise.all(group.map((r, i) => markSent(db, r, now, i === 0 ? result : {}, config.id, i === 0 ? finalCost : null)));
        stats.sent += group.length;
      } catch (err) {
        const text = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        for (const r of group) {
          const permanent = (err instanceof DeliveryError && err.permanent) || r.attempts >= maxAttempts;
          if (permanent) {
            await finish(db, r, sql`status = 'failed', last_error = ${text}`);
            stats.failed++;
            if (await fallback(db, r, text, now)) stats.fallbacks++;
          } else {
            await finish(db, r, sql`status = 'pending', last_error = ${text},
              next_attempt_at = ${iso(now)}::timestamptz + (${2 ** (r.attempts - 1)} * interval '1 minute')`);
            stats.retrying++;
          }
        }
      }
    } catch (err) {
      // Unexpected error (database, decryption): release the rows for a later attempt instead of waiting for the lease.
      const text = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      await Promise.all(group.map((r) => finish(db, r, sql`status = 'pending', last_error = ${text}, next_attempt_at = ${iso(now)}::timestamptz + interval '1 minute'`).catch(() => false)));
      stats.retrying += group.length;
    }
  }
  return stats;
}

// ---- escalation ---------------------------------------------------------------------------------------

export interface EscalationResult {
  escalated: number;
  notified: number;
}

/**
 * Critical alerts still open (not acknowledged) `escalation_minutes` after they were raised are escalated once to the
 * project managers of the project (priority critical: quiet hours ignored, fallback chain applies). The delay is a
 * country setting (Administration > Notifications); NULL disables escalation. Projects whose alerts are scripted
 * (`settings.analytics.evaluateAlerts = false`, demonstration) are skipped.
 */
export async function escalateAlerts(db: Db, now: Date = new Date()): Promise<EscalationResult> {
  const result: EscalationResult = { escalated: 0, notified: 0 };
  const due = await db.execute<{ id: string; minutes: number }>(sql`
    SELECT a.id, s.escalation_minutes AS minutes
    FROM alerts a
    JOIN notification_settings s ON s.country_id = a.country_id AND s.escalation_minutes IS NOT NULL
    JOIN projects p ON p.id = a.project_id
    WHERE a.status = 'open' AND a.severity = 'critical' AND a.escalated_at IS NULL
      AND a.raised_at <= ${iso(now)}::timestamptz - make_interval(mins => s.escalation_minutes)
      AND COALESCE(p.settings #>> '{analytics,evaluateAlerts}', 'true') <> 'false'
    ORDER BY a.raised_at LIMIT 100`);
  for (const d of due.rows) {
    await db.transaction(async (tx) => {
      const claim = await tx.execute<{
        id: string;
        country_id: string;
        project_id: string;
        project_name: string;
        threshold_name: string;
        indicator_name: { fr: string; en?: string | null };
        unit: { fr: string; en?: string | null } | null;
        target_name: string | null;
        unit_level: string;
        rule_type: "absolute" | "relative";
        value: string | null;
        baseline: string | null;
        change_pct: string | null;
        window_start: string;
        window_end: string;
      }>(sql`
        UPDATE alerts a SET escalated_at = ${iso(now)}::timestamptz
        FROM thresholds t, indicators i, projects p
        WHERE a.id = ${d.id}::uuid AND a.escalated_at IS NULL AND a.status = 'open'
          AND t.id = a.threshold_id AND i.id = a.indicator_id AND p.id = a.project_id
        RETURNING a.id, a.country_id, a.project_id, p.name AS project_name, t.name AS threshold_name, i.name AS indicator_name, i.unit,
                  a.target_name, a.unit_level, a.rule_type, a.value::text, a.baseline::text, a.change_pct::text, a.window_start::text, a.window_end::text`);
      const a = claim.rows[0];
      if (!a) return;
      const num = (v: string | null) => (v === null ? null : Number(v));
      const n = await enqueueNotification(tx, {
        source: "alert",
        event: "alert_escalated",
        countryId: a.country_id,
        projectId: a.project_id,
        alertId: a.id,
        priority: "critical",
        recipients: [{ kind: "role", role: "project_manager" }],
        payload: {
          thresholdName: a.threshold_name,
          indicatorName: a.indicator_name,
          unit: a.unit,
          targetName: a.target_name,
          targetLevel: a.unit_level,
          ruleType: a.rule_type,
          value: num(a.value),
          baseline: num(a.baseline),
          changePct: num(a.change_pct),
          windowStart: a.window_start,
          windowEnd: a.window_end,
          severity: "critical",
          link: `/?alert=${a.id}`,
          escalatedAfterMinutes: Number(d.minutes),
          projectName: a.project_name,
        },
        dedupeKey: `alert:${a.id}:escalated`,
        now,
      });
      await tx.execute(sql`INSERT INTO alert_events (alert_id, type, at, data) VALUES (${a.id}::uuid, 'escalated', ${iso(now)}::timestamptz,
                           ${JSON.stringify({ afterMinutes: Number(d.minutes), recipients: n })}::jsonb)`);
      result.escalated++;
      result.notified += n;
    });
  }
  return result;
}

// ---- provider callbacks ---------------------------------------------------------------------------------

const FAILED_STATUSES = new Set(["failed", "undelivered"]);

/**
 * Records a delivery status reported by a provider (WhatsApp webhook, Twilio status callback). A failed critical
 * message to a user hands over to the next channel of the fallback chain. Unknown message ids are ignored.
 */
export async function recordProviderStatus(
  db: Db,
  input: { channel: GatewayChannel; provider: string; providerMessageId: string; status: string; errorCode?: string | null; occurredAt?: Date | null },
  now: Date = new Date(),
): Promise<boolean> {
  const status = input.status.toLowerCase().slice(0, 32);
  const r = await db.execute<ClaimedRow>(sql`
    UPDATE notification_outbox SET provider_status = ${status}
    WHERE provider_message_id = ${input.providerMessageId} AND channel = ${input.channel}
    RETURNING id, country_id, project_id, user_id, channel, event, source, priority, payload, attempts, recipient_contact, alert_id, channel_id, digest, dedupe_key`);
  const row = r.rows[0];
  if (!row) return false;
  await db.execute(sql`
    INSERT INTO notification_deliveries (outbox_id, channel, provider, provider_message_id, status, error_code, occurred_at)
    VALUES (${row.id}, ${input.channel}, ${input.provider}, ${input.providerMessageId}, ${status}, ${input.errorCode?.slice(0, 64) ?? null},
            ${input.occurredAt ? iso(input.occurredAt) : null}::timestamptz)`);
  if (FAILED_STATUSES.has(status)) await fallback(db, { ...row, id: String(row.id) }, `provider_${status}`, now);
  return true;
}
