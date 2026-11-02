import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { auditActor, feedAccessLog, feedTokens, hitRateLimit, projects, recordAudit, type Db, type FeedTokenRow, type RequestContext } from "@mdp/db";
import { createFeedTokenSchema, feedScopeSchema, FEED_COLLECTIONS, FEED_LEVELS, type CreateFeedTokenInput, type FeedCollection, type FeedScope } from "@mdp/shared";
import { sha256 } from "../crypto";
import { fail, notFound } from "../errors";

/**
 * Partner tokens of the validated data feed (ADR-0029). A token is a random secret shown once at creation; the
 * platform keeps its SHA-256, a short hint, its scope (collections, levels), its expiry and its usage counters.
 * Every access is journalled (`feed_access_log`); the audit log receives one `feed.read` event per token and day
 * (never one per request) and one event per creation and revocation.
 */

const TOKEN_PREFIX = "mdpf_";

export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function tokenHash(token: string): string {
  return sha256(token);
}

export function tokenView(t: FeedTokenRow) {
  const scope = feedScopeSchema.parse(t.scope ?? {});
  return {
    id: t.id,
    projectId: t.projectId,
    label: t.label,
    tokenHint: t.tokenHint,
    scope,
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
    lastAccessAt: t.lastAccessAt,
    requestCount: Number(t.requestCount),
    rowCount: Number(t.rowCount),
    createdBy: t.createdBy,
    createdAt: t.createdAt,
    status: t.revokedAt ? ("revoked" as const) : t.expiresAt && t.expiresAt.getTime() <= Date.now() ? ("expired" as const) : ("active" as const),
  };
}
export type FeedTokenView = ReturnType<typeof tokenView>;

async function assertProjectOfCountry(db: Db, countryId: string, projectId: string) {
  const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.countryId, countryId)));
  if (!p) throw notFound("Project");
}

/** Creates a token; the clear value is returned once and never stored. Permission is checked by the route. */
export async function createFeedToken(db: Db, ctx: RequestContext, raw: CreateFeedTokenInput, now: () => Date = () => new Date()) {
  const input = createFeedTokenSchema.parse(raw);
  await assertProjectOfCountry(db, ctx.actor.countryId, input.projectId);
  if (input.expiresAt && new Date(input.expiresAt).getTime() <= now().getTime()) throw fail("expiry_in_past", "validation_failed", "The expiry must be in the future");
  const token = generateToken();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(feedTokens)
      .values({
        countryId: ctx.actor.countryId,
        projectId: input.projectId,
        label: input.label,
        tokenSha256: tokenHash(token),
        tokenHint: token.slice(0, TOKEN_PREFIX.length + 4),
        scope: input.scope,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdBy: ctx.actor.id,
        createdAt: now(),
      })
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: input.projectId,
      action: "feed.token.create",
      entityType: "feed_token",
      entityId: row!.id,
      next: { label: input.label, scope: input.scope, expiresAt: input.expiresAt, hint: row!.tokenHint },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { token, ...tokenView(row!) };
  });
}

export async function listFeedTokens(db: Db, countryId: string, projectId: string): Promise<FeedTokenView[]> {
  const rows = await db
    .select()
    .from(feedTokens)
    .where(and(eq(feedTokens.countryId, countryId), eq(feedTokens.projectId, projectId)))
    .orderBy(desc(feedTokens.createdAt));
  return rows.map(tokenView);
}

export async function getFeedToken(db: Db, countryId: string, id: string): Promise<FeedTokenRow> {
  const [t] = await db.select().from(feedTokens).where(and(eq(feedTokens.id, id), eq(feedTokens.countryId, countryId)));
  if (!t) throw notFound("Feed token");
  return t;
}

export async function revokeFeedToken(db: Db, ctx: RequestContext, id: string, now: () => Date = () => new Date()): Promise<FeedTokenView> {
  const current = await getFeedToken(db, ctx.actor.countryId, id);
  if (current.revokedAt) return tokenView(current);
  return db.transaction(async (tx) => {
    const [row] = await tx.update(feedTokens).set({ revokedAt: now(), revokedBy: ctx.actor.id }).where(eq(feedTokens.id, id)).returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: current.projectId,
      action: "feed.token.revoke",
      entityType: "feed_token",
      entityId: id,
      previous: { label: current.label, status: "active" },
      next: { label: current.label, status: "revoked", requestCount: Number(current.requestCount), rowCount: Number(current.rowCount) },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return tokenView(row!);
  });
}

export interface FeedAccessView {
  accessedAt: Date;
  collection: string;
  format: string;
  period: { from?: string; to?: string } | null;
  status: number;
  rowCount: number;
  durationMs: number;
}

/** Last accesses of a token (the console's journal). The client address is kept in the table, not returned. */
export async function listFeedAccesses(db: Db, countryId: string, tokenId: string, limit = 50): Promise<FeedAccessView[]> {
  await getFeedToken(db, countryId, tokenId);
  const rows = await db.select().from(feedAccessLog).where(eq(feedAccessLog.tokenId, tokenId)).orderBy(desc(feedAccessLog.accessedAt), desc(feedAccessLog.id)).limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => ({
    accessedAt: r.accessedAt,
    collection: r.collection,
    format: r.format,
    period: (r.period as FeedAccessView["period"]) ?? null,
    status: r.status,
    rowCount: r.rowCount,
    durationMs: r.durationMs,
  }));
}

// ------------------------------------------------------------------ authentication of a feed request

export type AuthFailure = "missing" | "invalid" | "revoked" | "expired";

export interface AuthenticatedToken {
  row: FeedTokenRow;
  scope: FeedScope;
}

/** Resolves a presented token. `viaUrl` tokens are accepted only when the token allows the URL key. */
export async function authenticateFeedToken(db: Db, presented: string | null, viaUrl: boolean, now: () => Date = () => new Date()): Promise<{ ok: true; token: AuthenticatedToken } | { ok: false; reason: AuthFailure; row?: FeedTokenRow }> {
  if (presented === null) return { ok: false, reason: "missing" };
  // An empty value (header with another scheme, empty key parameter) is a presented, invalid token.
  if (!presented.startsWith(TOKEN_PREFIX) || presented.length > 200) return { ok: false, reason: "invalid" };
  const [row] = await db.select().from(feedTokens).where(eq(feedTokens.tokenSha256, tokenHash(presented)));
  if (!row) return { ok: false, reason: "invalid" };
  const scope = feedScopeSchema.parse(row.scope ?? {});
  if (viaUrl && !scope.allowUrlKey) return { ok: false, reason: "invalid" };
  if (row.revokedAt) return { ok: false, reason: "revoked", row };
  if (row.expiresAt && row.expiresAt.getTime() <= now().getTime()) return { ok: false, reason: "expired", row };
  return { ok: true, token: { row, scope } };
}

export function allowedCollections(scope: FeedScope): FeedCollection[] {
  return scope.collections.length ? [...scope.collections] : [...FEED_COLLECTIONS];
}

export function allowedLevels(scope: FeedScope): string[] {
  return scope.levels.length ? [...scope.levels] : [...FEED_LEVELS];
}

/** Fixed window per token (the limit is shared by every web container, R-NF-12). */
export async function feedRateLimit(db: Db, tokenId: string, max: number, windowSeconds = 60) {
  return hitRateLimit(db, `feed:${tokenId}`, max, windowSeconds);
}

export interface AccessRecord {
  token: FeedTokenRow;
  collection: string;
  format: "json" | "csv" | "metadata" | "service";
  period: { from?: string; to?: string } | null;
  status: number;
  rowCount: number;
  durationMs: number;
  ip: string | null;
}

/**
 * Journals one access, moves the counters of the token and, on the first access of a new UTC day, writes the
 * `feed.read` audit event summarising the previous day's accesses of the token (aggregated, no row per request).
 */
export async function recordFeedAccess(db: Db, a: AccessRecord, now: () => Date = () => new Date()): Promise<void> {
  const at = now();
  const today = at.toISOString().slice(0, 10);
  await db.transaction(async (tx) => {
    await tx.insert(feedAccessLog).values({
      tokenId: a.token.id,
      projectId: a.token.projectId,
      accessedAt: at,
      collection: a.collection,
      format: a.format,
      period: a.period,
      status: a.status,
      rowCount: a.rowCount,
      durationMs: a.durationMs,
      ip: a.ip,
    });
    const served = a.status < 400 ? 1 : 0;
    const [row] = await tx
      .update(feedTokens)
      .set({
        lastAccessAt: at,
        requestCount: sql`${feedTokens.requestCount} + ${served}`,
        rowCount: sql`${feedTokens.rowCount} + ${a.rowCount}`,
      })
      .where(eq(feedTokens.id, a.token.id))
      .returning({ auditDay: feedTokens.auditDay });
    const previousDay = row?.auditDay ?? null;
    if (previousDay === today) return;
    // Claim the day first (compare-and-set) so that concurrent requests write a single summary.
    const claimed = await tx
      .update(feedTokens)
      .set({ auditDay: today })
      .where(and(eq(feedTokens.id, a.token.id), previousDay ? eq(feedTokens.auditDay, previousDay) : sql`${feedTokens.auditDay} IS NULL`))
      .returning({ id: feedTokens.id });
    if (!claimed.length) return;
    const summary = previousDay
      ? await tx.execute<{ collection: string; requests: number; rows: number; refused: number }>(sql`
          SELECT collection, count(*)::int AS requests, COALESCE(sum(row_count), 0)::int AS rows, count(*) FILTER (WHERE status >= 400)::int AS refused
            FROM feed_access_log WHERE token_id = ${a.token.id}::uuid AND (accessed_at AT TIME ZONE 'UTC')::date = ${previousDay}::date GROUP BY collection ORDER BY collection`)
      : null;
    await recordAudit(tx, {
      actor: null,
      countryId: a.token.countryId,
      projectId: a.token.projectId,
      action: "feed.read",
      entityType: "feed_token",
      entityId: a.token.id,
      next: {
        label: a.token.label,
        day: previousDay ?? today,
        ...(previousDay
          ? { collections: summary?.rows ?? [], requests: (summary?.rows ?? []).reduce((n, r) => n + Number(r.requests), 0), rows: (summary?.rows ?? []).reduce((n, r) => n + Number(r.rows), 0) }
          : { firstAccess: at.toISOString(), collection: a.collection }),
        nextSummaryDay: today,
      },
    });
  });
}
