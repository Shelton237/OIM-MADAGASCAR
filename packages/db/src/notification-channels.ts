import { and, eq, sql } from "drizzle-orm";
import {
  monthStart,
  notificationSettingsSchema,
  PROVIDER_SECRETS,
  PROVIDER_SETTINGS,
  providerChannel,
  quietHoursSchema,
  type ChannelInput,
  type ChannelPatch,
  type ChannelView,
  type ConfigurableChannel,
  type ConfigurableProvider,
  type DeliveryLogEntry,
  type GatewayChannel,
  type GatewayEvent,
  type NotificationPriority,
  type NotificationSettings,
  type NotificationSource,
  type OutboxStatus,
  type QuietHours,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { enqueueNotification, getNotificationSettings } from "./notifications";
import { notificationChannels, notificationOutbox, notificationSettings, type NotificationChannelRow } from "./schema-core";
import { hintOf, openSecret, sealSecret } from "./secrets";

/**
 * Channel configuration of the notification gateway (Administration > Notifications, ADR-0021): one row per provider
 * destination and country. Secrets are write-only: stored encrypted as one JSON map, returned as hints only.
 * A stored secret is bound to the origin of the endpoint it was entered for: changing the URL or host of a channel
 * requires entering its secrets again, so a console change cannot send a token to another server.
 */

function settingsOf(provider: ConfigurableProvider, raw: unknown): Record<string, unknown> {
  const parsed = PROVIDER_SETTINGS[provider].safeParse(raw ?? {});
  if (!parsed.success) throw new ServiceError("validation_failed", "Invalid channel settings", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  if (provider === "http_json") {
    const s = parsed.data as { bodyTemplate: string };
    // The template must stay valid JSON whatever the values (they are escaped when filled).
    try {
      JSON.parse(s.bodyTemplate.replace(/\{\{\s*\w+\s*\}\}/g, "x"));
    } catch {
      throw new ServiceError("validation_failed", "bodyTemplate is not valid JSON", [{ path: "settings.bodyTemplate", message: "invalid_json" }]);
    }
  }
  return parsed.data as Record<string, unknown>;
}

/** Origin the secrets are sent to (null when the URL is itself the secret, as for Teams). */
function endpointOrigin(provider: ConfigurableProvider, settings: Record<string, unknown>): string | null {
  const url = provider === "twilio" || provider === "befiana" ? settings.baseUrl : provider === "webhook_hmac" || provider === "http_json" ? settings.url : provider === "meta_cloud" ? "https://graph.facebook.com" : null;
  if (typeof url !== "string") return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function readSecrets(row: Pick<NotificationChannelRow, "secretEncrypted">): Record<string, string> {
  if (!row.secretEncrypted) return {};
  return JSON.parse(openSecret(row.secretEncrypted)) as Record<string, string>;
}

function mergeSecrets(provider: ConfigurableProvider, current: Record<string, string>, patch: Record<string, string | null>): Record<string, string> {
  const allowed = PROVIDER_SECRETS[provider] as readonly string[];
  const next = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) throw new ServiceError("validation_failed", `Unknown secret "${k}" for ${provider}`);
    if (v === null) delete next[k];
    else next[k] = v.trim();
  }
  return next;
}

const hintsOf = (secrets: Record<string, string>) => Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hintOf(v)]));

export interface ChannelUsage {
  monthStart: string;
  units: number;
  messages: number;
}

/** Units and messages sent through a channel since the start of the month (time zone of the country settings). */
export async function channelUsage(db: Executor, channelId: string, tz: string, now: Date = new Date()): Promise<ChannelUsage> {
  const start = monthStart(now, tz);
  const res = await db.execute<{ units: string | null; messages: number }>(sql`
    SELECT COALESCE(sum(cost_units), 0)::text AS units, count(*)::int AS messages FROM notification_outbox
    WHERE channel_id = ${channelId}::uuid AND status = 'sent' AND sent_at >= ${start.toISOString()}::timestamptz`);
  return { monthStart: start.toISOString(), units: Number(res.rows[0]?.units ?? 0), messages: Number(res.rows[0]?.messages ?? 0) };
}

async function view(db: Executor, row: NotificationChannelRow, tz: string, now?: Date): Promise<ChannelView> {
  return {
    id: row.id,
    channel: row.channel as ConfigurableChannel,
    provider: row.provider as ConfigurableProvider,
    name: row.name,
    enabled: row.enabled,
    settings: row.settings,
    secrets: row.secretHints,
    monthlyCapUnits: row.monthlyCapUnits === null ? null : Number(row.monthlyCapUnits),
    quietHours: (row.quietHours as QuietHours | null) ?? null,
    usage: await channelUsage(db, row.id, tz, now),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Audit form: settings and secret names, never secret values. */
const auditForm = (v: ChannelView) => ({ ...v, usage: undefined, secrets: Object.keys(v.secrets).sort() });

export async function listChannels(db: Executor, countryId: string, now?: Date): Promise<ChannelView[]> {
  const settings = await getNotificationSettings(db, countryId);
  const rows = await db.select().from(notificationChannels).where(eq(notificationChannels.countryId, countryId)).orderBy(notificationChannels.channel, notificationChannels.name);
  return Promise.all(rows.map((r) => view(db, r, settings.timezone, now)));
}

export async function requireChannel(db: Executor, countryId: string, id: string): Promise<NotificationChannelRow> {
  const [row] = await db.select().from(notificationChannels).where(and(eq(notificationChannels.id, id), eq(notificationChannels.countryId, countryId)));
  if (!row) throw new ServiceError("not_found", "Channel not found");
  return row;
}

function checkComplete(provider: ConfigurableProvider, enabled: boolean, secrets: Record<string, string>): void {
  if (!enabled) return;
  const required: readonly string[] = provider === "meta_cloud" ? ["accessToken", "appSecret", "verifyToken"] : PROVIDER_SECRETS[provider];
  const missing = required.filter((k) => !secrets[k]);
  if (missing.length) throw new ServiceError("validation_failed", "credentials_required", { missing });
}

async function conflictGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string; constraint?: string }; constraint?: string };
    if (e.code === "23505" || e.cause?.code === "23505") throw new ServiceError("conflict", "A channel with this name exists, or another provider is already enabled for this channel");
    throw err;
  }
}

export async function createChannel(db: Db, ctx: RequestContext, input: ChannelInput): Promise<ChannelView> {
  const countryId = ctx.actor.countryId;
  const provider = input.provider;
  const settings = settingsOf(provider, input.settings);
  const secrets = mergeSecrets(provider, {}, input.secrets);
  checkComplete(provider, input.enabled, secrets);
  const tz = (await getNotificationSettings(db, countryId)).timezone;
  return conflictGuard(() =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .insert(notificationChannels)
        .values({
          countryId,
          channel: providerChannel(provider),
          provider,
          name: input.name,
          enabled: input.enabled,
          settings,
          secretEncrypted: Object.keys(secrets).length ? sealSecret(JSON.stringify(secrets)) : null,
          secretHints: hintsOf(secrets),
          monthlyCapUnits: input.monthlyCapUnits === null ? null : String(input.monthlyCapUnits),
          quietHours: input.quietHours,
          createdBy: ctx.actor.id,
          updatedBy: ctx.actor.id,
        })
        .returning();
      const v = await view(tx, row!, tz);
      await recordAudit(tx, { actor: auditActor(ctx.actor), countryId, action: "notification_channel.create", entityType: "notification_channel", entityId: row!.id, next: auditForm(v), ip: ctx.ip, requestId: ctx.requestId });
      return v;
    }),
  );
}

export async function updateChannel(db: Db, ctx: RequestContext, id: string, patch: ChannelPatch): Promise<ChannelView> {
  const countryId = ctx.actor.countryId;
  const tz = (await getNotificationSettings(db, countryId)).timezone;
  return conflictGuard(() =>
    db.transaction(async (tx) => {
      const [current] = await tx.select().from(notificationChannels).where(and(eq(notificationChannels.id, id), eq(notificationChannels.countryId, countryId))).for("update");
      if (!current) throw new ServiceError("not_found", "Channel not found");
      const provider = current.provider as ConfigurableProvider;
      const before = await view(tx, current, tz);
      const settings = patch.settings ? settingsOf(provider, { ...current.settings, ...patch.settings }) : current.settings;
      let secrets = readSecrets(current);
      const originChanged = endpointOrigin(provider, current.settings) !== endpointOrigin(provider, settings);
      const supplied = Object.values(patch.secrets ?? {}).filter((v) => typeof v === "string");
      if (originChanged && Object.keys(secrets).length && supplied.length === 0) {
        throw new ServiceError("validation_failed", "credentials_required", { reason: "endpoint_changed" });
      }
      // A new endpoint never inherits the secrets of the previous one.
      if (originChanged) secrets = {};
      secrets = mergeSecrets(provider, secrets, patch.secrets ?? {});
      const enabled = patch.enabled ?? current.enabled;
      checkComplete(provider, enabled, secrets);
      const [row] = await tx
        .update(notificationChannels)
        .set({
          name: patch.name ?? current.name,
          enabled,
          settings,
          secretEncrypted: Object.keys(secrets).length ? sealSecret(JSON.stringify(secrets)) : null,
          secretHints: hintsOf(secrets),
          monthlyCapUnits: patch.monthlyCapUnits === undefined ? current.monthlyCapUnits : patch.monthlyCapUnits === null ? null : String(patch.monthlyCapUnits),
          quietHours: patch.quietHours === undefined ? current.quietHours : patch.quietHours,
          updatedBy: ctx.actor.id,
          updatedAt: new Date(),
        })
        .where(eq(notificationChannels.id, id))
        .returning();
      const after = await view(tx, row!, tz);
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId,
        action: "notification_channel.update",
        entityType: "notification_channel",
        entityId: id,
        previous: auditForm(before),
        next: { ...auditForm(after), secretsChanged: Object.keys(patch.secrets ?? {}).sort() },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return after;
    }),
  );
}

export async function deleteChannel(db: Db, ctx: RequestContext, id: string): Promise<void> {
  const countryId = ctx.actor.countryId;
  await db.transaction(async (tx) => {
    const row = await requireChannel(tx, countryId, id);
    await tx.execute(sql`UPDATE notification_outbox SET status = 'cancelled', last_error = 'channel_deleted' WHERE channel_id = ${id}::uuid AND status = 'pending'`);
    await tx.delete(notificationChannels).where(eq(notificationChannels.id, id));
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId, action: "notification_channel.delete", entityType: "notification_channel", entityId: id, previous: { channel: row.channel, provider: row.provider, name: row.name }, ip: ctx.ip, requestId: ctx.requestId });
  });
}

/**
 * "Send a test to myself": e-mail and phone channels go to the administrator's own address or verified number;
 * Teams and webhook destinations receive the test in their channel. Delivered by the next dispatcher pass.
 */
export async function enqueueChannelTest(db: Db, ctx: RequestContext, target: { channelId: string } | { email: true }, now: Date = new Date()): Promise<{ queued: number }> {
  const countryId = ctx.actor.countryId;
  return db.transaction(async (tx) => {
    const dedupeKey = `test:${ctx.actor.id}:${now.getTime()}`;
    let queued = 0;
    let entityId: string | null = null;
    if ("email" in target) {
      queued = await enqueueNotification(tx, { source: "system", event: "channel_test", countryId, priority: "critical", recipients: [{ kind: "user", userId: ctx.actor.id }], channels: ["email"], forceChannels: true, payload: { link: "/admin/notifications" }, dedupeKey, now });
    } else {
      const row = await requireChannel(tx, countryId, target.channelId);
      entityId = row.id;
      if (!row.enabled) throw new ServiceError("conflict", "channel_disabled");
      if (row.channel === "sms" || row.channel === "whatsapp") {
        queued = await enqueueNotification(tx, { source: "system", event: "channel_test", countryId, priority: "critical", recipients: [{ kind: "user", userId: ctx.actor.id }], channels: [row.channel], forceChannels: true, payload: { link: "/admin/notifications" }, dedupeKey, now });
        if (!queued) throw new ServiceError("conflict", "no_verified_contact");
      } else {
        const r = await tx
          .insert(notificationOutbox)
          .values({ countryId, channel: row.channel, event: "channel_test", source: "system", priority: "critical", payload: { link: "/admin/notifications" }, channelId: row.id, recipientContact: { kind: "channel", channelId: row.id }, dedupeKey, nextAttemptAt: now })
          .returning({ id: notificationOutbox.id });
        queued = r.length;
      }
    }
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId, action: "notification_channel.test", entityType: "notification_channel", entityId, next: { queued }, ip: ctx.ip, requestId: ctx.requestId });
    return { queued };
  });
}

// ---- dispatch side --------------------------------------------------------------------------------

export interface DispatchChannelConfig {
  /** null for e-mail (SMTP_* of the server). */
  id: string | null;
  channel: GatewayChannel;
  provider: string;
  name: string;
  settings: Record<string, unknown>;
  /** Decrypted: only the worker reads this, never an API response. */
  secrets: Record<string, string>;
  monthlyCapUnits: number | null;
  quietHours: QuietHours | null;
}

function toConfig(row: NotificationChannelRow): DispatchChannelConfig {
  const qh = quietHoursSchema.safeParse(row.quietHours);
  return {
    id: row.id,
    channel: row.channel as GatewayChannel,
    provider: row.provider,
    name: row.name,
    settings: row.settings,
    secrets: readSecrets(row),
    monthlyCapUnits: row.monthlyCapUnits === null ? null : Number(row.monthlyCapUnits),
    quietHours: qh.success ? qh.data : null,
  };
}

/** Configuration used to send on a channel: the destination row for Teams/webhook, the enabled provider otherwise. */
export async function loadDispatchConfig(db: Executor, countryId: string, channel: GatewayChannel, channelId: string | null): Promise<DispatchChannelConfig | null> {
  if (channel === "email") return { id: null, channel, provider: "smtp", name: "SMTP", settings: {}, secrets: {}, monthlyCapUnits: null, quietHours: null };
  const where = channelId
    ? and(eq(notificationChannels.id, channelId), eq(notificationChannels.enabled, true))
    : and(eq(notificationChannels.countryId, countryId), eq(notificationChannels.channel, channel), eq(notificationChannels.enabled, true));
  const [row] = await db.select().from(notificationChannels).where(where).limit(1);
  return row ? toConfig(row) : null;
}

/** Configuration of a channel by id, decrypted, for a provider callback (signature check). Enabled or not. */
export async function loadChannelSecrets(db: Executor, id: string): Promise<DispatchChannelConfig | null> {
  const [row] = await db.select().from(notificationChannels).where(eq(notificationChannels.id, id));
  return row ? toConfig(row) : null;
}

// ---- country settings -------------------------------------------------------------------------------

export async function updateNotificationSettings(db: Db, ctx: RequestContext, input: NotificationSettings): Promise<NotificationSettings> {
  const next = notificationSettingsSchema.parse(input);
  try {
    new Intl.DateTimeFormat("en", { timeZone: next.timezone });
  } catch {
    throw new ServiceError("validation_failed", "Unknown time zone");
  }
  const countryId = ctx.actor.countryId;
  return db.transaction(async (tx) => {
    const previous = await getNotificationSettings(tx, countryId);
    await tx
      .insert(notificationSettings)
      .values({ countryId, escalationMinutes: next.escalationMinutes, digestHour: next.digestHour, timezone: next.timezone, updatedBy: ctx.actor.id })
      .onConflictDoUpdate({ target: notificationSettings.countryId, set: { escalationMinutes: next.escalationMinutes, digestHour: next.digestHour, timezone: next.timezone, updatedBy: ctx.actor.id, updatedAt: new Date() } });
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId, action: "notification_settings.update", entityType: "country", entityId: countryId, previous, next, ip: ctx.ip, requestId: ctx.requestId });
    return next;
  });
}

// ---- delivery log (administrators) --------------------------------------------------------------------

export async function listDeliveries(
  db: Executor,
  countryId: string,
  q: { status?: OutboxStatus; channel?: GatewayChannel; source?: NotificationSource; limit: number; offset: number },
): Promise<{ items: DeliveryLogEntry[]; total: number }> {
  const where = [sql`o.country_id = ${countryId}::uuid`];
  if (q.status) where.push(sql`o.status = ${q.status}`);
  if (q.channel) where.push(sql`o.channel = ${q.channel}`);
  if (q.source) where.push(sql`o.source = ${q.source}`);
  const w = sql.join(where, sql` AND `);
  // Only metadata: no payload (it may name a dataset or a place), no address, no phone number.
  const res = await db.execute<{
    id: string;
    created_at: Date;
    source: NotificationSource;
    event: GatewayEvent;
    channel: GatewayChannel;
    priority: NotificationPriority;
    status: OutboxStatus;
    attempts: number;
    user_name: string | null;
    channel_name: string | null;
    external: boolean;
    sent_at: Date | null;
    provider_status: string | null;
    cost_units: string | null;
    last_error: string | null;
  }>(sql`
    SELECT o.id, o.created_at, o.source, o.event, o.channel, o.priority, o.status, o.attempts, u.name AS user_name, c.name AS channel_name,
           (o.user_id IS NULL AND o.recipient_contact ->> 'kind' = 'email') AS external, o.sent_at, o.provider_status, o.cost_units::text, o.last_error
    FROM notification_outbox o
    LEFT JOIN users u ON u.id = o.user_id
    LEFT JOIN notification_channels c ON c.id = o.channel_id
    WHERE ${w} ORDER BY o.created_at DESC, o.id DESC LIMIT ${q.limit} OFFSET ${q.offset}`);
  const total = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM notification_outbox o WHERE ${w}`);
  return {
    items: res.rows.map((r) => ({
      id: Number(r.id),
      createdAt: new Date(r.created_at).toISOString(),
      source: r.source,
      event: r.event,
      channel: r.channel,
      priority: r.priority,
      status: r.status,
      attempts: Number(r.attempts),
      recipient: r.user_name ?? (r.external ? "external" : (r.channel_name ?? "-")),
      sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
      providerStatus: r.provider_status,
      costUnits: r.cost_units === null ? null : Number(r.cost_units),
      error: r.last_error,
    })),
    total: Number(total.rows[0]?.n ?? 0),
  };
}
