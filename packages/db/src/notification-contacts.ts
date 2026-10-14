import { randomInt } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { normalizePhone, phoneHint, type ContactChannel, type ContactView } from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { cancelPendingFor, enqueueNotification } from "./notifications";
import { requireProject } from "./projects";
import { hitRateLimit } from "./ratelimit";
import { userContacts, type UserContactRow } from "./schema-core";
import { keyedHash, openSecret, randomToken, sameHex, sealSecret, sha256Hex } from "./secrets";

/**
 * Phone contacts of users (SMS, WhatsApp) and single-use acknowledgement links (ADR-0021).
 * A phone number is personal data (R-NF-15): encrypted at rest, shown as a hint, never logged nor audited, erased on
 * revocation and deletable. A channel is usable only with consent (timestamped) and a verified number: a 6-digit code,
 * valid 10 minutes, 5 attempts, sent on the channel itself.
 */

export const CODE_TTL_MINUTES = 10;
export const CODE_MAX_ATTEMPTS = 5;
/** Codes a user may request per hour (all channels). */
export const CODE_SENDS_PER_HOUR = 5;
export const ACK_TOKEN_TTL_HOURS = 72;

function contactView(channel: ContactChannel, row: UserContactRow | undefined, now: Date = new Date()): ContactView {
  return {
    channel,
    hint: row?.addressHint ?? null,
    verified: Boolean(row?.verifiedAt && !row.revokedAt),
    verifiedAt: row?.verifiedAt?.toISOString() ?? null,
    consentAt: row?.consentAt?.toISOString() ?? null,
    consentSource: row?.consentSource ?? null,
    revokedAt: row?.revokedAt?.toISOString() ?? null,
    pendingVerification: Boolean(row?.codeHash && row.codeExpiresAt && row.codeExpiresAt > now && !row.verifiedAt),
  };
}

export async function listContacts(db: Executor, userId: string): Promise<ContactView[]> {
  const rows = await db.select().from(userContacts).where(eq(userContacts.userId, userId));
  return (["sms", "whatsapp"] as const).map((c) => contactView(c, rows.find((r) => r.channel === c)));
}

/** Decrypted number of a usable contact, for the dispatcher only. */
export async function contactAddress(db: Executor, userId: string, channel: ContactChannel, opts: { allowUnverified?: boolean } = {}): Promise<string | null> {
  const [row] = await db.select().from(userContacts).where(and(eq(userContacts.userId, userId), eq(userContacts.channel, channel)));
  if (!row || row.revokedAt || !row.addressEncrypted || !row.consentAt) return null;
  if (!row.verifiedAt && !opts.allowUnverified) return null;
  return openSecret(row.addressEncrypted);
}

async function sendCode(tx: Executor, ctx: RequestContext, row: UserContactRow, now: Date): Promise<void> {
  const limit = await hitRateLimit(tx, `contact-code:${ctx.actor.id}`, CODE_SENDS_PER_HOUR, 3600);
  if (!limit.allowed) throw new ServiceError("rate_limited", "Too many codes requested", undefined, { "retry-after": String(limit.retryAfterSeconds) });
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await tx
    .update(userContacts)
    .set({ codeHash: keyedHash(`${row.id}:${code}`), codeExpiresAt: new Date(now.getTime() + CODE_TTL_MINUTES * 60_000), codeAttempts: 0, codeSentAt: now, updatedAt: now })
    .where(eq(userContacts.id, row.id));
  await enqueueNotification(tx, {
    source: "system",
    event: "contact_verification",
    countryId: ctx.actor.countryId,
    priority: "critical",
    recipients: [{ kind: "user", userId: ctx.actor.id }],
    channels: [row.channel as ContactChannel],
    forceChannels: true,
    // The code is encrypted in the outbox too; the dispatcher decrypts it when rendering.
    payload: { link: "/account/notifications", codeEncrypted: sealSecret(code) },
    dedupeKey: `verify:${row.id}:${now.getTime()}`,
    now,
  });
}

/** Adds or replaces the number of a channel (consent required) and sends a verification code to it. */
export async function upsertContact(db: Db, ctx: RequestContext, input: { channel: ContactChannel; phone: string; consent: true }, now: Date = new Date()): Promise<ContactView> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new ServiceError("validation_failed", "invalid_phone", [{ path: "phone", message: "invalid_phone" }]);
  if (input.consent !== true) throw new ServiceError("validation_failed", "consent_required");
  return db.transaction(async (tx) => {
    const values = {
      addressEncrypted: sealSecret(phone),
      addressHint: phoneHint(phone),
      verifiedAt: null,
      consentAt: now,
      consentSource: "profile",
      revokedAt: null,
      codeHash: null,
      codeExpiresAt: null,
      codeAttempts: 0,
      updatedAt: now,
    };
    const [row] = await tx
      .insert(userContacts)
      .values({ userId: ctx.actor.id, channel: input.channel, ...values })
      .onConflictDoUpdate({ target: [userContacts.userId, userContacts.channel], set: values })
      .returning();
    // A new number is unverified: whatever was queued for the previous one is dropped.
    await cancelPendingFor(tx, ctx.actor.id, input.channel, "contact_changed");
    await sendCode(tx, ctx, row!, now);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      action: "notification_contact.add",
      entityType: "user",
      entityId: ctx.actor.id,
      // Hint only: the number never reaches the audit log.
      next: { channel: input.channel, hint: row!.addressHint, consentAt: now.toISOString(), consentSource: "profile" },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    const [fresh] = await tx.select().from(userContacts).where(eq(userContacts.id, row!.id));
    return contactView(input.channel, fresh, now);
  });
}

async function lockContact(tx: Executor, userId: string, channel: ContactChannel): Promise<UserContactRow> {
  const [row] = await tx.select().from(userContacts).where(and(eq(userContacts.userId, userId), eq(userContacts.channel, channel))).for("update");
  if (!row || row.revokedAt || !row.addressEncrypted) throw new ServiceError("not_found", "No number for this channel");
  return row;
}

export async function resendContactCode(db: Db, ctx: RequestContext, channel: ContactChannel, now: Date = new Date()): Promise<ContactView> {
  return db.transaction(async (tx) => {
    const row = await lockContact(tx, ctx.actor.id, channel);
    if (row.verifiedAt) throw new ServiceError("conflict", "already_verified");
    if (row.codeSentAt && now.getTime() - row.codeSentAt.getTime() < 60_000) throw new ServiceError("rate_limited", "Wait one minute before asking for a new code", undefined, { "retry-after": "60" });
    await sendCode(tx, ctx, row, now);
    const [fresh] = await tx.select().from(userContacts).where(eq(userContacts.id, row.id));
    return contactView(channel, fresh, now);
  });
}

/** Checks a code. Every attempt counts; the fifth wrong code or an expired code requires a new one. */
export async function verifyContact(db: Db, ctx: RequestContext, channel: ContactChannel, code: string, now: Date = new Date()): Promise<ContactView> {
  const outcome = await db.transaction(async (tx) => {
    const row = await lockContact(tx, ctx.actor.id, channel);
    if (row.verifiedAt) return { view: contactView(channel, row, now) };
    if (!row.codeHash || !row.codeExpiresAt) return { error: "code_required" as const };
    if (row.codeExpiresAt <= now) {
      await tx.update(userContacts).set({ codeHash: null, codeExpiresAt: null, updatedAt: now }).where(eq(userContacts.id, row.id));
      return { error: "code_expired" as const };
    }
    const attempts = row.codeAttempts + 1;
    if (!sameHex(keyedHash(`${row.id}:${code}`), row.codeHash)) {
      const exhausted = attempts >= CODE_MAX_ATTEMPTS;
      await tx
        .update(userContacts)
        .set(exhausted ? { codeHash: null, codeExpiresAt: null, codeAttempts: attempts, updatedAt: now } : { codeAttempts: attempts, updatedAt: now })
        .where(eq(userContacts.id, row.id));
      return { error: exhausted ? ("too_many_attempts" as const) : ("invalid_code" as const), remaining: Math.max(0, CODE_MAX_ATTEMPTS - attempts) };
    }
    const [done] = await tx
      .update(userContacts)
      .set({ verifiedAt: now, codeHash: null, codeExpiresAt: null, codeAttempts: attempts, updatedAt: now })
      .where(eq(userContacts.id, row.id))
      .returning();
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: ctx.actor.countryId, action: "notification_contact.verify", entityType: "user", entityId: ctx.actor.id, next: { channel, hint: done!.addressHint }, ip: ctx.ip, requestId: ctx.requestId });
    return { view: contactView(channel, done, now) };
  });
  // Errors are raised after the commit so that the attempt counter is kept.
  if ("error" in outcome && outcome.error) throw new ServiceError("validation_failed", outcome.error, { remaining: "remaining" in outcome ? outcome.remaining : undefined });
  return (outcome as { view: ContactView }).view;
}

/** Withdraws consent: the number is erased, the dates of consent and withdrawal are kept. */
export async function revokeContact(db: Db, ctx: RequestContext, channel: ContactChannel, now: Date = new Date()): Promise<ContactView> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(userContacts).where(and(eq(userContacts.userId, ctx.actor.id), eq(userContacts.channel, channel))).for("update");
    if (!row) throw new ServiceError("not_found", "No number for this channel");
    const [done] = await tx
      .update(userContacts)
      .set({ addressEncrypted: null, addressHint: null, verifiedAt: null, revokedAt: now, codeHash: null, codeExpiresAt: null, updatedAt: now })
      .where(eq(userContacts.id, row.id))
      .returning();
    await cancelPendingFor(tx, ctx.actor.id, channel, "consent_revoked");
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: ctx.actor.countryId, action: "notification_contact.revoke", entityType: "user", entityId: ctx.actor.id, next: { channel, revokedAt: now.toISOString() }, ip: ctx.ip, requestId: ctx.requestId });
    return contactView(channel, done, now);
  });
}

/** Deletes the contact row entirely (right to erasure). */
export async function deleteContact(db: Db, ctx: RequestContext, channel: ContactChannel): Promise<void> {
  await db.transaction(async (tx) => {
    const r = await tx.delete(userContacts).where(and(eq(userContacts.userId, ctx.actor.id), eq(userContacts.channel, channel))).returning({ id: userContacts.id });
    if (!r.length) throw new ServiceError("not_found", "No number for this channel");
    await cancelPendingFor(tx, ctx.actor.id, channel, "contact_deleted");
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: ctx.actor.countryId, action: "notification_contact.delete", entityType: "user", entityId: ctx.actor.id, next: { channel }, ip: ctx.ip, requestId: ctx.requestId });
  });
}

// ---- acknowledgement links (/a/<token>) ---------------------------------------------------------------

/** Creates a single-use link token for a user and an alert. Only its SHA-256 is stored. */
export async function createAckToken(db: Executor, input: { alertId: string; userId: string; outboxId?: number | null; now?: Date; ttlHours?: number }): Promise<string> {
  const now = input.now ?? new Date();
  const token = randomToken(32);
  await db.execute(sql`
    INSERT INTO notification_ack_tokens (token_hash, alert_id, user_id, outbox_id, created_at, expires_at)
    VALUES (${sha256Hex(token)}, ${input.alertId}::uuid, ${input.userId}::uuid, ${input.outboxId ?? null}, ${now.toISOString()}::timestamptz,
            ${new Date(now.getTime() + (input.ttlHours ?? ACK_TOKEN_TTL_HOURS) * 3_600_000).toISOString()}::timestamptz)`);
  return token;
}

export type AckTokenError = "invalid_link" | "link_expired" | "link_used" | "other_user";

type TokenRow = {
  alert_id: string;
  user_id: string;
  expires_at: Date;
  used_at: Date | null;
  project_id: string;
  status: string;
};

async function findToken(db: Executor, token: string, lock: boolean): Promise<TokenRow | null> {
  const r = await db.execute<TokenRow>(sql`
    SELECT t.alert_id, t.user_id, t.expires_at, t.used_at, a.project_id, a.status
    FROM notification_ack_tokens t JOIN alerts a ON a.id = t.alert_id
    WHERE t.token_hash = ${sha256Hex(token)} ${lock ? sql`FOR UPDATE OF t` : sql``}`);
  return r.rows[0] ?? null;
}

function tokenError(row: TokenRow | null, userId: string, now: Date): AckTokenError | null {
  if (!row) return "invalid_link";
  if (row.user_id !== userId) return "other_user";
  if (row.used_at) return "link_used";
  if (new Date(row.expires_at) <= now) return "link_expired";
  return null;
}

/** What the confirmation page shows: the alert the link points to, for the logged-in user it was sent to. */
export async function peekAckToken(db: Executor, user: RequestContext["actor"], token: string, now: Date = new Date()): Promise<{ alertId: string; status: string } | { error: AckTokenError }> {
  const row = await findToken(db, token, false);
  const error = tokenError(row, user.id, now);
  if (error) return { error };
  await requireProject(db, user, row!.project_id, "data:read");
  return { alertId: row!.alert_id, status: row!.status };
}

/**
 * Acknowledges the alert of a link after the user confirmed on the page (never on a plain GET: mail scanners open
 * links). The link is bound to its user, single-use and expiring; the user must also hold `data:comment` on the project.
 * Writes the alert history and the audit log like the acknowledgement from the screen (R-AL-5).
 */
export async function acknowledgeWithToken(db: Db, ctx: RequestContext, token: string, note?: string, now: Date = new Date()): Promise<{ alertId: string; acknowledged: boolean }> {
  return db.transaction(async (tx) => {
    const row = await findToken(tx, token, true);
    const error = tokenError(row, ctx.actor.id, now);
    if (error) throw new ServiceError(error === "invalid_link" ? "not_found" : "conflict", error);
    const project = await requireProject(tx, ctx.actor, row!.project_id, "data:comment");
    await tx.execute(sql`UPDATE notification_ack_tokens SET used_at = ${now.toISOString()}::timestamptz WHERE token_hash = ${sha256Hex(token)}`);
    const done = await tx.execute(sql`
      UPDATE alerts SET status = 'acknowledged', acknowledged_at = ${now.toISOString()}::timestamptz, acknowledged_by = ${ctx.actor.id}::uuid, acknowledge_note = ${note ?? null}
      WHERE id = ${row!.alert_id}::uuid AND status = 'open'`);
    if (!done.rowCount) return { alertId: row!.alert_id, acknowledged: false };
    await tx.execute(sql`INSERT INTO alert_events (alert_id, type, actor_id, data) VALUES (${row!.alert_id}::uuid, 'acknowledged', ${ctx.actor.id}::uuid,
                         ${JSON.stringify({ via: "link", ...(note ? { note } : {}) })}::jsonb)`);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: "alert.acknowledge",
      entityType: "alert",
      entityId: row!.alert_id,
      previous: { status: "open" },
      next: { status: "acknowledged", via: "link", note: note ?? null },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { alertId: row!.alert_id, acknowledged: true };
  });
}
