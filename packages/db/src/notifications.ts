import { and, eq, inArray, lte, sql } from "drizzle-orm";
import {
  WORKFLOW_CHANNELS,
  NOTIFICATION_EVENTS,
  rolesOnProject,
  visibleStates,
  type AuthUser,
  type Membership,
  type NotificationEvent,
  type NotificationMessage,
  type NotificationPayload,
  type NotificationSender,
  type Role,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { memberships, users, type ProjectRow } from "./schema";
import { notificationOutbox, notificationPreferences, type DatasetRow } from "./schema-core";

/**
 * R-VW-6: e-mail notifications. Domain code calls enqueueDatasetNotification() inside the transaction that
 * changes the data; the worker drains the outbox through dispatchNotifications() with one sender per channel.
 * Messages carry a deep link only: no comment text, no respondent data.
 */

const MAX_ATTEMPTS = 5;

/** Roles notified for each event; comment_added is refined by the caller (thread participants, mentions). */
export const EVENT_TARGET_ROLES: Record<NotificationEvent, readonly Role[]> = {
  dataset_awaiting_review: ["hq_reviewer"],
  dataset_validated: ["country_analyst", "project_manager"],
  dataset_rejected: ["country_analyst", "project_manager"],
  comment_added: ["country_analyst", "hq_reviewer", "project_manager"],
  // The batch is back under review: the reviewers who validated it and the country team (ADR-0019).
  dataset_changed_after_validation: ["hq_reviewer", "country_analyst"],
};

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

/** Inserts outbox rows for the eligible recipients. Returns how many were queued. */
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
  const optedOut = await tx
    .select({ userId: notificationPreferences.userId, channel: notificationPreferences.channel })
    .from(notificationPreferences)
    .where(
      and(
        inArray(notificationPreferences.userId, candidates.map((c) => c.id)),
        eq(notificationPreferences.event, input.event),
        eq(notificationPreferences.enabled, false),
      ),
    );

  const payload: NotificationPayload = {
    datasetId: dataset.id,
    datasetCode: dataset.code,
    datasetName: dataset.name,
    projectName: project.name,
    actorName: input.actor?.name ?? null,
    reason: input.reason ?? null,
    link: `/validation?lot=${dataset.id}`,
  };

  const values: (typeof notificationOutbox.$inferInsert)[] = [];
  for (const c of candidates) {
    const authUser: AuthUser = {
      id: c.id,
      countryId: c.countryId,
      status: "active",
      memberships: grants.filter((g) => g.userId === c.id).map((g): Membership => ({ projectId: g.projectId, role: g.role as Role })),
    };
    // A recipient must be able to see the dataset in its current state (SRS 6.2): never leak through a mail.
    if (!visibleStates(rolesOnProject(authUser, project)).includes(dataset.state)) continue;
    for (const channel of WORKFLOW_CHANNELS) {
      if (optedOut.some((o) => o.userId === c.id && o.channel === channel)) continue;
      values.push({ countryId: project.countryId, projectId: project.id, userId: c.id, channel, event: input.event, datasetId: dataset.id, payload });
    }
  }
  if (!values.length) return 0;
  await tx.insert(notificationOutbox).values(values);
  return values.length;
}

// ---- Preferences ----------------------------------------------------------------------------------

export interface NotificationPreferenceView {
  event: NotificationEvent;
  channel: (typeof WORKFLOW_CHANNELS)[number];
  enabled: boolean;
}

/** Full matrix for the caller; a missing row means enabled (opt-out model). */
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

export async function setNotificationPreferences(
  db: Db,
  ctx: RequestContext,
  prefs: { event: NotificationEvent; channel: (typeof WORKFLOW_CHANNELS)[number]; enabled: boolean }[],
): Promise<NotificationPreferenceView[]> {
  return db.transaction(async (tx) => {
    const previous = await getNotificationPreferences(tx, ctx.actor.id);
    for (const p of prefs) {
      await tx
        .insert(notificationPreferences)
        .values({ userId: ctx.actor.id, event: p.event, channel: p.channel, enabled: p.enabled })
        .onConflictDoUpdate({
          target: [notificationPreferences.userId, notificationPreferences.event, notificationPreferences.channel],
          set: { enabled: p.enabled, updatedAt: new Date() },
        });
    }
    const next = await getNotificationPreferences(tx, ctx.actor.id);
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

// ---- Dispatch (worker) ----------------------------------------------------------------------------

export interface DispatchResult {
  sent: number;
  failed: number;
  retrying: number;
}

/**
 * Sends pending outbox rows through the sender registered for their channel. Rows are claimed with
 * FOR UPDATE SKIP LOCKED, so several workers can run it concurrently. Delivery is at-least-once: a failure
 * is retried with exponential backoff (1, 2, 4... minutes) up to MAX_ATTEMPTS, then marked failed.
 */
export async function dispatchNotifications(
  db: Db,
  senders: readonly NotificationSender[],
  opts: { batchSize?: number; now?: Date } = {},
): Promise<DispatchResult> {
  const now = opts.now ?? new Date();
  const result: DispatchResult = { sent: 0, failed: 0, retrying: 0 };
  const byChannel = new Map(senders.map((s) => [s.channel, s]));
  if (!byChannel.size) return result;

  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.status, "pending"),
          lte(notificationOutbox.nextAttemptAt, now),
          inArray(notificationOutbox.channel, [...byChannel.keys()]),
        ),
      )
      .orderBy(notificationOutbox.id)
      .limit(opts.batchSize ?? 25)
      .for("update", { skipLocked: true });

    for (const row of rows) {
      const [user] = await tx.select().from(users).where(eq(users.id, row.userId));
      const sender = byChannel.get(row.channel as NotificationMessage["channel"]);
      try {
        if (!user || user.status !== "active") throw new PermanentFailure("recipient_unavailable");
        if (!sender) throw new PermanentFailure("no_sender");
        await sender.send({
          outboxId: row.id,
          event: row.event as NotificationEvent,
          channel: row.channel as NotificationMessage["channel"],
          recipient: { userId: user.id, email: user.email, name: user.name, locale: user.locale === "en" ? "en" : "fr" },
          payload: row.payload as NotificationPayload,
        });
        await tx.update(notificationOutbox).set({ status: "sent", sentAt: new Date(), attempts: row.attempts + 1, lastError: null }).where(eq(notificationOutbox.id, row.id));
        result.sent++;
      } catch (err) {
        const attempts = row.attempts + 1;
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        const permanent = err instanceof PermanentFailure || attempts >= MAX_ATTEMPTS;
        await tx
          .update(notificationOutbox)
          .set({
            status: permanent ? "failed" : "pending",
            attempts,
            lastError: message,
            nextAttemptAt: sql`${now.toISOString()}::timestamptz + (${2 ** (attempts - 1)} * interval '1 minute')`,
          })
          .where(eq(notificationOutbox.id, row.id));
        if (permanent) result.failed++;
        else result.retrying++;
      }
    }
  });
  return result;
}

class PermanentFailure extends Error {}
