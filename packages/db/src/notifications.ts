import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  BROADCAST_EVENTS,
  defaultChannelEnabled,
  digestWindowEnd,
  DEFAULT_NOTIFICATION_SETTINGS,
  NOTIFICATION_EVENTS,
  PREFERENCE_EVENTS,
  USER_CHANNELS,
  WORKFLOW_CHANNELS,
  rolesOnProject,
  visibleStates,
  type AuthUser,
  type DigestMode,
  type GatewayEvent,
  type GatewayPreferenceView,
  type Membership,
  type NotificationEvent,
  type NotificationPayload,
  type NotificationPriority,
  type NotificationSettings,
  type NotificationSource,
  type PreferenceEvent,
  type ProjectRole,
  type Role,
  type UserChannel,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { memberships, users, type ProjectRow } from "./schema";
import {
  notificationChannels,
  notificationOutbox,
  notificationPreferences,
  notificationSettings,
  userContacts,
  type DatasetRow,
} from "./schema-core";

/**
 * Notification gateway, producer side (ADR-0021). Every producer (workflow events, alerts, ingestion failures, report
 * bulletins, system messages) calls enqueueNotification() inside the transaction that changes the data. The function
 * resolves the recipients, applies each user's channel preferences and digest choice, adds the Teams and webhook
 * destinations subscribed to the event, and writes one outbox row per (recipient, channel). The worker drains the
 * outbox with runNotificationDispatch() (./notification-dispatch.ts).
 * Payloads carry a deep link only: no comment text, no respondent data.
 */

/** Roles notified for each workflow event; comment_added is refined by the caller (thread participants, mentions). */
export const EVENT_TARGET_ROLES: Record<NotificationEvent, readonly Role[]> = {
  dataset_awaiting_review: ["hq_reviewer"],
  // Regional level of the three-level circuit (ADR-0025); the workflow service widens it in external mode.
  dataset_awaiting_regional_review: ["regional_reviewer"],
  dataset_validated: ["country_analyst", "project_manager"],
  dataset_rejected: ["country_analyst", "project_manager"],
  comment_added: ["country_analyst", "hq_reviewer", "regional_reviewer", "project_manager"],
  // The batch is back under review: the reviewers who validated it and the country team (ADR-0019).
  dataset_changed_after_validation: ["hq_reviewer", "regional_reviewer", "country_analyst"],
};

export type GatewayRecipient =
  | { kind: "user"; userId: string }
  /** External address (historical threshold recipients, KoBo connector alert list). */
  | { kind: "email"; address: string }
  /** Members of `projectId` holding the role. */
  | { kind: "role"; role: ProjectRole }
  /** Active platform administrators of the country. */
  | { kind: "administrators" };

export interface EnqueueNotificationInput {
  source: NotificationSource;
  event: GatewayEvent;
  countryId: string;
  projectId?: string | null;
  datasetId?: string | null;
  alertId?: string | null;
  priority?: NotificationPriority;
  recipients: readonly GatewayRecipient[];
  /** No respondent data. Must hold `link` (path inside the application or absolute URL). */
  payload: Record<string, unknown> & { link: string };
  /** Idempotency: the same key never queues the same (recipient, channel) twice. */
  dedupeKey?: string | null;
  /**
   * Personal channels considered. Default: every channel, filtered by the user's preferences. With
   * `forceChannels`, the listed channels are used regardless of preferences and no Teams/webhook destination is added
   * (system messages, fallback of a critical message).
   */
  channels?: readonly UserChannel[];
  forceChannels?: boolean;
  /** Users excluded (the actor of a workflow event). */
  excludeUserIds?: readonly string[];
  now?: Date;
}

const hashKey = (s: string) => createHash("sha256").update(s.trim().toLowerCase()).digest("hex").slice(0, 32);

export async function getNotificationSettings(db: Executor, countryId: string): Promise<NotificationSettings> {
  const [row] = await db.select().from(notificationSettings).where(eq(notificationSettings.countryId, countryId));
  if (!row) return { ...DEFAULT_NOTIFICATION_SETTINGS };
  return { escalationMinutes: row.escalationMinutes, digestHour: row.digestHour, timezone: row.timezone };
}

/** Resolves the recipients to active user ids (roles and administrators expanded). */
async function resolveUsers(tx: Executor, input: EnqueueNotificationInput): Promise<string[]> {
  const ids = new Set<string>();
  const roles = new Set<ProjectRole>();
  let admins = false;
  for (const r of input.recipients) {
    if (r.kind === "user") ids.add(r.userId);
    else if (r.kind === "role") roles.add(r.role);
    else if (r.kind === "administrators") admins = true;
  }
  if (roles.size && input.projectId) {
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.projectId, input.projectId), inArray(memberships.role, [...roles])));
    for (const r of rows) ids.add(r.userId);
  }
  if (admins) {
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.role, "administrator"), isNull(memberships.projectId), eq(users.countryId, input.countryId)));
    for (const r of rows) ids.add(r.userId);
  }
  for (const id of input.excludeUserIds ?? []) ids.delete(id);
  if (!ids.size) return [];
  const active = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, [...ids]), eq(users.status, "active")));
  return active.map((u) => u.id);
}

/** Inserts the outbox rows of one event. Returns how many rows were queued (duplicates of a dedupe key excluded). */
export async function enqueueNotification(tx: Executor, input: EnqueueNotificationInput): Promise<number> {
  const now = input.now ?? new Date();
  const priority = input.priority ?? "normal";
  const userIds = await resolveUsers(tx, input);
  const isPreferenceEvent = (PREFERENCE_EVENTS as readonly string[]).includes(input.event);
  const channels = input.channels ?? USER_CHANNELS;

  const prefs = userIds.length && isPreferenceEvent
    ? await tx
        .select()
        .from(notificationPreferences)
        .where(and(inArray(notificationPreferences.userId, userIds), eq(notificationPreferences.event, input.event)))
    : [];
  const contacts = userIds.length
    ? await tx
        .select({ userId: userContacts.userId, channel: userContacts.channel, verifiedAt: userContacts.verifiedAt, revokedAt: userContacts.revokedAt })
        .from(userContacts)
        .where(inArray(userContacts.userId, userIds))
    : [];
  const settings = await getNotificationSettings(tx, input.countryId);

  type Row = typeof notificationOutbox.$inferInsert;
  const base = {
    countryId: input.countryId,
    projectId: input.projectId ?? null,
    datasetId: input.datasetId ?? null,
    alertId: input.alertId ?? null,
    event: input.event,
    source: input.source,
    priority,
    payload: input.payload,
    nextAttemptAt: now,
  } satisfies Partial<Row>;
  const key = (recipient: string, channel: string) => (input.dedupeKey ? `${input.dedupeKey}|${recipient}|${channel}` : null);
  const values: Row[] = [];

  for (const userId of userIds) {
    let queued = 0;
    for (const channel of channels) {
      const pref = prefs.find((p) => p.userId === userId && p.channel === channel);
      const enabled = input.forceChannels ? true : pref ? pref.enabled : defaultChannelEnabled(channel);
      if (!enabled) continue;
      if (channel !== "email") {
        const c = contacts.find((x) => x.userId === userId && x.channel === channel);
        // Without a usable number the row could only fail; verification codes go to a number not yet verified.
        const usable = c && !c.revokedAt && (c.verifiedAt || input.event === "contact_verification");
        if (!usable) continue;
      }
      const digest = (pref?.digest ?? "immediate") as DigestMode;
      const deferred = priority !== "critical" && isPreferenceEvent && digest !== "immediate" && !input.forceChannels;
      values.push({
        ...base,
        userId,
        channel,
        digest: deferred ? digest : null,
        nextAttemptAt: deferred ? digestWindowEnd(now, digest as Exclude<DigestMode, "immediate">, settings.timezone, settings.digestHour) : now,
        dedupeKey: key(`u:${userId}`, channel),
      });
      queued++;
    }
    // A critical message always reaches the user: e-mail when every channel is switched off.
    if (!queued && priority === "critical" && !input.forceChannels) {
      values.push({ ...base, userId, channel: "email", dedupeKey: key(`u:${userId}`, "email") });
    }
  }

  const external = new Set<string>();
  for (const r of input.recipients) {
    if (r.kind !== "email") continue;
    const address = r.address.trim();
    if (!address || external.has(address.toLowerCase())) continue;
    external.add(address.toLowerCase());
    values.push({ ...base, userId: null, channel: "email", recipientContact: { kind: "email", address }, dedupeKey: key(`e:${hashKey(address)}`, "email") });
  }

  // Forced channels (system messages, fallback of one user's message) never go to the Teams/webhook destinations again.
  if (!input.forceChannels && (BROADCAST_EVENTS as readonly string[]).includes(input.event)) {
    const destinations = await tx
      .select()
      .from(notificationChannels)
      .where(and(eq(notificationChannels.countryId, input.countryId), eq(notificationChannels.enabled, true), inArray(notificationChannels.channel, ["teams", "webhook"])));
    for (const d of destinations) {
      const s = d.settings as { events?: string[]; projectIds?: string[] };
      if (!(s.events ?? []).includes(input.event)) continue;
      if (s.projectIds?.length && (!input.projectId || !s.projectIds.includes(input.projectId))) continue;
      values.push({ ...base, userId: null, channel: d.channel, channelId: d.id, recipientContact: { kind: "channel", channelId: d.id }, dedupeKey: key(`c:${d.id}`, d.channel) });
    }
  }

  if (!values.length) return 0;
  const inserted = await tx.insert(notificationOutbox).values(values).onConflictDoNothing({ target: notificationOutbox.dedupeKey }).returning({ id: notificationOutbox.id });
  return inserted.length;
}

// ---- Workflow events (R-VW-6) -----------------------------------------------------------------------

export interface EnqueueInput {
  event: NotificationEvent;
  dataset: DatasetRow;
  project: ProjectRow;
  actor: { id: string; name: string } | null;
  /** Roles on the project to notify (default: EVENT_TARGET_ROLES[event]). Pass [] to notify only `extraUserIds`. */
  targetRoles?: readonly Role[];
  /** Users notified regardless of role (mentions, thread participants). Role visibility rules still apply. */
  extraUserIds?: readonly string[];
  reason?: string | null;
}

/**
 * Workflow producer: keeps only the users allowed to see the dataset in its current state (SRS 6.2, never leak
 * through a message), then hands over to enqueueNotification(). Returns how many rows were queued.
 */
export async function enqueueDatasetNotification(tx: Executor, input: EnqueueInput): Promise<number> {
  const { dataset, project } = input;
  const targetRoles = input.targetRoles ?? EVENT_TARGET_ROLES[input.event];

  const ids = new Set<string>(input.extraUserIds ?? []);
  if (targetRoles.length) {
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.projectId, project.id), inArray(memberships.role, [...targetRoles])));
    for (const r of rows) ids.add(r.userId);
  }
  if (input.actor) ids.delete(input.actor.id);
  if (!ids.size) return 0;

  const candidates = await tx.select().from(users).where(and(inArray(users.id, [...ids]), eq(users.status, "active")));
  if (!candidates.length) return 0;
  const grants = await tx
    .select({ userId: memberships.userId, projectId: memberships.projectId, role: memberships.role })
    .from(memberships)
    .where(inArray(memberships.userId, candidates.map((c) => c.id)));
  const allowed = candidates.filter((c) => {
    const authUser: AuthUser = {
      id: c.id,
      countryId: c.countryId,
      status: "active",
      memberships: grants.filter((g) => g.userId === c.id).map((g): Membership => ({ projectId: g.projectId, role: g.role as Role })),
    };
    return visibleStates(rolesOnProject(authUser, project)).includes(dataset.state);
  });
  if (!allowed.length) return 0;

  const payload: NotificationPayload = {
    datasetId: dataset.id,
    datasetCode: dataset.code,
    datasetName: dataset.name,
    projectName: project.name,
    actorName: input.actor?.name ?? null,
    reason: input.reason ?? null,
    link: `/validation?lot=${dataset.id}`,
  };
  return enqueueNotification(tx, {
    source: "workflow",
    event: input.event,
    countryId: project.countryId,
    projectId: project.id,
    datasetId: dataset.id,
    recipients: allowed.map((c) => ({ kind: "user", userId: c.id })),
    payload: { ...payload },
  });
}

// ---- Preferences --------------------------------------------------------------------------------------

export interface NotificationPreferenceView {
  event: NotificationEvent;
  channel: (typeof WORKFLOW_CHANNELS)[number];
  enabled: boolean;
}

/** Workflow events by e-mail (historical view, R-VW-6); a missing row means enabled. */
export async function getNotificationPreferences(db: Executor, userId: string): Promise<NotificationPreferenceView[]> {
  const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  const out: NotificationPreferenceView[] = [];
  for (const event of NOTIFICATION_EVENTS) {
    for (const channel of WORKFLOW_CHANNELS) {
      const row = rows.find((r) => r.event === event && r.channel === channel);
      out.push({ event, channel, enabled: row ? row.enabled : true });
    }
  }
  return out;
}

/** Full matrix event x channel with the digest choice. Missing row: e-mail on, SMS and WhatsApp off, immediate. */
export async function getGatewayPreferences(db: Executor, userId: string): Promise<GatewayPreferenceView[]> {
  const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  const out: GatewayPreferenceView[] = [];
  for (const event of PREFERENCE_EVENTS) {
    for (const channel of USER_CHANNELS) {
      const row = rows.find((r) => r.event === event && r.channel === channel);
      out.push({ event, channel, enabled: row ? row.enabled : defaultChannelEnabled(channel), digest: (row?.digest ?? "immediate") as DigestMode });
    }
  }
  return out;
}

export async function setNotificationPreferences(
  db: Db,
  ctx: RequestContext,
  prefs: { event: PreferenceEvent; channel: UserChannel; enabled: boolean; digest?: DigestMode }[],
): Promise<GatewayPreferenceView[]> {
  return db.transaction(async (tx) => {
    const previous = await getGatewayPreferences(tx, ctx.actor.id);
    for (const p of prefs) {
      const digest = p.digest ?? previous.find((x) => x.event === p.event && x.channel === p.channel)?.digest ?? "immediate";
      await tx
        .insert(notificationPreferences)
        .values({ userId: ctx.actor.id, event: p.event, channel: p.channel, enabled: p.enabled, digest })
        .onConflictDoUpdate({
          target: [notificationPreferences.userId, notificationPreferences.event, notificationPreferences.channel],
          set: { enabled: p.enabled, digest, updatedAt: new Date() },
        });
    }
    const next = await getGatewayPreferences(tx, ctx.actor.id);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      action: "notification_preferences.update",
      entityType: "user",
      entityId: ctx.actor.id,
      previous,
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return next;
  });
}

/** Active users of a country whose e-mail is in the list (case-insensitive). */
export async function activeUsersByEmail(db: Executor, countryId: string, emails: readonly string[]): Promise<{ id: string; email: string }[]> {
  const lowered = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!lowered.length) return [];
  const r = await db.execute<{ id: string; email: string }>(sql`
    SELECT id, email FROM users WHERE country_id = ${countryId}::uuid AND status = 'active'
      AND lower(email) IN (${sql.join(
        lowered.map((e) => sql`${e}`),
        sql`, `,
      )})`);
  return r.rows;
}

/** Cancels the queued messages of a user on a channel (contact revoked or deleted). */
export async function cancelPendingFor(tx: Executor, userId: string, channel: UserChannel, reason: string): Promise<number> {
  const r = await tx.execute(sql`
    UPDATE notification_outbox SET status = 'cancelled', last_error = ${reason}, lease_until = NULL
    WHERE user_id = ${userId}::uuid AND channel = ${channel} AND status = 'pending'`);
  return r.rowCount ?? 0;
}
