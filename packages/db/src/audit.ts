import { and, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import type { Executor } from "./client";
import { auditEvents, type AuditEventRow } from "./schema";

/**
 * Audit log (R-AC-3, R-NF-16). This module deliberately exposes only INSERT and SELECT;
 * the database additionally rejects UPDATE, DELETE and TRUNCATE through triggers.
 */

export interface AuditActor {
  id: string;
  email: string;
}

export interface AuditInput {
  actor: AuditActor | null;
  countryId?: string | null;
  projectId?: string | null;
  /** Dotted verb, e.g. "user.create", "membership.grant", "auth.login_failed". */
  action: string;
  entityType: string;
  entityId?: string | null;
  previous?: unknown;
  next?: unknown;
  ip?: string | null;
  requestId?: string | null;
}

const SENSITIVE_KEY = /pass(word)?|hash|secret|token|mfa_?secret/i;

/** Removes credential-like fields so that secrets can never reach the log. */
export function sanitizeForAudit(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeForAudit);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(k)) continue;
      out[k] = sanitizeForAudit(v);
    }
    return out;
  }
  return value;
}

export async function recordAudit(db: Executor, input: AuditInput): Promise<void> {
  await db.insert(auditEvents).values(auditRow(input));
}

/** Several events in as few statements as possible (bulk lifecycle changes); same sanitising as recordAudit. */
export async function recordAuditMany(db: Executor, inputs: readonly AuditInput[]): Promise<void> {
  for (let i = 0; i < inputs.length; i += 500) {
    const chunk = inputs.slice(i, i + 500);
    if (chunk.length) await db.insert(auditEvents).values(chunk.map(auditRow));
  }
}

function auditRow(input: AuditInput): typeof auditEvents.$inferInsert {
  return {
    actorId: input.actor?.id ?? null,
    actorEmail: input.actor?.email ?? null,
    countryId: input.countryId ?? null,
    projectId: input.projectId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    previousValue: input.previous === undefined ? null : sanitizeForAudit(input.previous),
    newValue: input.next === undefined ? null : sanitizeForAudit(input.next),
    ip: input.ip ?? null,
    requestId: input.requestId ?? null,
  };
}

export interface AuditFilter {
  projectId?: string;
  actorId?: string;
  entityType?: string;
  entityId?: string;
  action?: string;
  from?: Date;
  to?: Date;
  /** When set, restrict results to these projects (used for project-scoped readers). */
  restrictToProjects?: string[];
  limit?: number;
  offset?: number;
}

function auditConditions(f: AuditFilter): SQL[] {
  const conds: SQL[] = [];
  if (f.projectId) conds.push(eq(auditEvents.projectId, f.projectId));
  if (f.actorId) conds.push(eq(auditEvents.actorId, f.actorId));
  if (f.entityType) conds.push(eq(auditEvents.entityType, f.entityType));
  if (f.entityId) conds.push(eq(auditEvents.entityId, f.entityId));
  if (f.action) conds.push(eq(auditEvents.action, f.action));
  if (f.from) conds.push(gte(auditEvents.occurredAt, f.from));
  if (f.to) conds.push(lte(auditEvents.occurredAt, f.to));
  if (f.restrictToProjects) {
    conds.push(
      f.restrictToProjects.length
        ? sql`${auditEvents.projectId} IN (${sql.join(f.restrictToProjects.map((p) => sql`${p}`), sql`, `)})`
        : sql`false`,
    );
  }
  return conds;
}

export async function listAudit(db: Executor, f: AuditFilter = {}): Promise<AuditEventRow[]> {
  const conds = auditConditions(f);
  return db
    .select()
    .from(auditEvents)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(Math.min(f.limit ?? 100, 1000))
    .offset(f.offset ?? 0);
}

/** Number of events matching the filter, ignoring pagination (used by the log screen footer). */
export async function countAudit(db: Executor, f: AuditFilter = {}): Promise<number> {
  const conds = auditConditions(f);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(conds.length ? and(...conds) : undefined);
  return row?.n ?? 0;
}

const CSV_COLUMNS = [
  "id",
  "occurred_at",
  "actor_id",
  "actor_email",
  "action",
  "entity_type",
  "entity_id",
  "country_id",
  "project_id",
  "previous_value",
  "new_value",
  "ip",
  "request_id",
] as const;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function auditToCsv(rows: AuditEventRow[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.occurredAt.toISOString(),
        r.actorId,
        r.actorEmail,
        r.action,
        r.entityType,
        r.entityId,
        r.countryId,
        r.projectId,
        r.previousValue,
        r.newValue,
        r.ip,
        r.requestId,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
