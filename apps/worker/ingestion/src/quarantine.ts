import { sql } from "drizzle-orm";
import { auditActor, recordAudit, ServiceError, type Db, type Executor, type RequestContext } from "@mdp/db";
import type { AdminLevel } from "@mdp/shared";
import { invalidateGeoIndex, type QuarantineReason } from "./geo-resolve";
import { rankUnits, type RankedUnit } from "./geo-admin";
import type { PlaceInput } from "./normalise";
import { displayLabel, locationKey } from "./normalise";
import { normaliseKey, pgArray } from "./text";

/**
 * Quarantine of unresolved places (R-GEO-3). A label that cannot be resolved is recorded here, its submissions are kept
 * (location_status = 'quarantined', raw payload intact) and a person maps it to a reference unit. Nothing is deleted,
 * nothing is guessed: similarity scores only order the suggestions shown to that person.
 */

export async function recordQuarantine(
  tx: Executor,
  e: { countryId: string; place: PlaceInput; reason: QuarantineReason; projectId: string | null; formId: string },
): Promise<string | null> {
  const key = locationKey(e.place);
  const label = displayLabel(e.place);
  if (!key || !label) return null;
  const p = e.place.parts;
  const hint: AdminLevel | null = p.commune ? "commune" : p.district ? "district" : p.region ? "region" : null;
  const projects = e.projectId ? [e.projectId] : [];
  await tx.execute(sql`
    INSERT INTO location_quarantine AS q (country_id, location_key, label, parts, level_hint, project_ids, form_ids, occurrences, reason)
    VALUES (${e.countryId}, ${key}, ${label}, ${JSON.stringify(p)}::jsonb, ${hint}, ${pgArray(projects)}::uuid[], ${pgArray([e.formId])}::uuid[], 1, ${e.reason})
    ON CONFLICT (country_id, location_key) DO UPDATE SET
      occurrences = q.occurrences + 1,
      last_seen_at = now(),
      reason = EXCLUDED.reason,
      status = 'open',
      resolved_unit_id = CASE WHEN q.status = 'resolved' THEN NULL ELSE q.resolved_unit_id END,
      project_ids = ARRAY(SELECT DISTINCT unnest(q.project_ids || EXCLUDED.project_ids)),
      form_ids = ARRAY(SELECT DISTINCT unnest(q.form_ids || EXCLUDED.form_ids))`);
  return key;
}

export interface QuarantineView {
  id: string;
  label: string;
  locationKey: string;
  parts: unknown;
  levelHint: AdminLevel | null;
  occurrences: number;
  status: "open" | "resolved";
  reason: string;
  projectIds: string[];
  formIds: string[];
  resolvedUnitId: string | null;
  resolvedUnitName: string | null;
  resolvedAt: Date | null;
  reintegratedCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  suggestions?: RankedUnit[];
}
type QRow = {
  id: string; label: string; location_key: string; parts: unknown; level_hint: AdminLevel | null; occurrences: number; status: "open" | "resolved";
  reason: string; project_ids: string[]; form_ids: string[]; resolved_unit_id: string | null; resolved_unit_name: string | null;
  resolved_at: Date | null; reintegrated_count: number; first_seen_at: Date; last_seen_at: Date; country_id: string;
};
const toView = (r: QRow): QuarantineView => ({
  id: r.id, label: r.label, locationKey: r.location_key, parts: r.parts, levelHint: r.level_hint, occurrences: r.occurrences, status: r.status,
  reason: r.reason, projectIds: r.project_ids, formIds: r.form_ids, resolvedUnitId: r.resolved_unit_id, resolvedUnitName: r.resolved_unit_name,
  resolvedAt: r.resolved_at, reintegratedCount: r.reintegrated_count, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at,
});
const Q_SELECT = sql`SELECT q.*, u.name AS resolved_unit_name FROM location_quarantine q LEFT JOIN admin_units u ON u.id = q.resolved_unit_id`;

export async function listQuarantine(
  db: Executor,
  countryId: string,
  f: { status: "open" | "resolved" | "all"; projectId?: string; q?: string; limit: number; offset: number; restrictToProjects?: string[] | "all" },
): Promise<{ items: QuarantineView[]; total: number; openCount: number }> {
  const conds = [sql`q.country_id = ${countryId}`];
  if (f.status !== "all") conds.push(sql`q.status = ${f.status}`);
  if (f.projectId) conds.push(sql`${f.projectId}::uuid = ANY(q.project_ids)`);
  if (f.q) conds.push(sql`q.location_key LIKE ${`%${normaliseKey(f.q)}%`}`);
  if (f.restrictToProjects && f.restrictToProjects !== "all") conds.push(sql`q.project_ids && ${pgArray(f.restrictToProjects)}::uuid[]`);
  const where = sql.join(conds, sql` AND `);
  const rows = await db.execute<QRow>(sql`${Q_SELECT} WHERE ${where} ORDER BY q.status, q.occurrences DESC, q.last_seen_at DESC LIMIT ${f.limit} OFFSET ${f.offset}`);
  const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM location_quarantine q WHERE ${where}`);
  // One single count of unresolved places, shared by every screen (design 06, inconsistency 7).
  const open = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM location_quarantine WHERE country_id = ${countryId} AND status = 'open'`);
  const items = rows.rows.map(toView);
  const open_ = items.filter((i) => i.status === "open" && i.levelHint);
  for (const item of open_.slice(0, 50)) item.suggestions = await rankUnits(db, countryId, item.label.split(" / ").at(-1) ?? item.label, { level: item.levelHint!, limit: 3 });
  return { items, total: Number(total.rows[0]?.n ?? 0), openCount: Number(open.rows[0]?.n ?? 0) };
}

export async function getQuarantine(db: Executor, countryId: string, id: string): Promise<(QuarantineView & { sample: unknown[] }) | null> {
  const r = await db.execute<QRow>(sql`${Q_SELECT} WHERE q.country_id = ${countryId} AND q.id = ${id}`);
  const row = r.rows[0];
  if (!row) return null;
  const view = toView(row);
  const last = view.label.split(" / ").at(-1) ?? view.label;
  view.suggestions = await rankUnits(db, countryId, last, { limit: 8, ...(view.levelHint ? { level: view.levelHint } : {}) });
  const sample = await db.execute(sql`SELECT id, kobo_uuid, form_id, submitted_at FROM submissions
    WHERE country_id = ${countryId} AND location_key = ${row.location_key} AND location_status = 'quarantined' ORDER BY submitted_at DESC LIMIT 10`);
  return { ...view, sample: sample.rows };
}

export interface ResolveResult {
  id: string;
  unitId: string;
  reintegrated: number;
  aliasCreated: boolean;
}

/**
 * Maps one quarantined label to a unit. The mapping is reused for every later occurrence of the same label, optionally
 * stored as a name variant of the unit, and the quarantined submissions are re-integrated (R-GEO-3).
 */
export async function resolveQuarantine(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { unitId: string; createAlias: boolean },
  allowed: (entry: { projectIds: string[] }) => boolean,
): Promise<ResolveResult> {
  const countryId = ctx.actor.countryId;
  const out = await db.transaction((tx) => resolveInTx(tx as unknown as Executor, ctx, id, input, allowed));
  invalidateGeoIndex(countryId);
  return out;
}

export async function resolveQuarantineBulk(
  db: Db,
  ctx: RequestContext,
  ids: string[],
  input: { unitId: string; createAlias: boolean },
  allowed: (entry: { projectIds: string[] }) => boolean,
): Promise<{ results: ResolveResult[]; reintegrated: number }> {
  const results = await db.transaction(async (tx) => {
    const acc: ResolveResult[] = [];
    for (const id of ids) acc.push(await resolveInTx(tx as unknown as Executor, ctx, id, input, allowed));
    return acc;
  });
  invalidateGeoIndex(ctx.actor.countryId);
  return { results, reintegrated: results.reduce((n, r) => n + r.reintegrated, 0) };
}

async function resolveInTx(
  tx: Executor,
  ctx: RequestContext,
  id: string,
  input: { unitId: string; createAlias: boolean },
  allowed: (entry: { projectIds: string[] }) => boolean,
): Promise<ResolveResult> {
  const countryId = ctx.actor.countryId;
  const q = await tx.execute<QRow>(sql`SELECT * FROM location_quarantine WHERE id = ${id} AND country_id = ${countryId} FOR UPDATE`);
  const entry = q.rows[0];
  if (!entry) throw new ServiceError("not_found", "Quarantine entry not found");
  if (!allowed({ projectIds: entry.project_ids })) throw new ServiceError("forbidden", "Not allowed");
  const u = await tx.execute<{ id: string; level: AdminLevel }>(sql`SELECT id, level FROM admin_units WHERE id = ${input.unitId} AND country_id = ${countryId} AND status = 'active'`);
  const unit = u.rows[0];
  if (!unit) throw new ServiceError("validation_failed", "Unit not found or retired");

  let aliasCreated = false;
  const parts = (entry.parts ?? {}) as { region?: string; district?: string; commune?: string; label?: string };
  const deepest = parts.label ?? parts.commune ?? parts.district ?? parts.region;
  if (input.createAlias && deepest && entry.location_key.indexOf("point:") !== 0) {
    const r = await tx.execute(sql`INSERT INTO location_aliases (country_id, unit_id, alias, alias_key, source, created_by)
      VALUES (${countryId}, ${unit.id}, ${deepest}, ${normaliseKey(deepest)}, 'quarantine', ${ctx.actor.id}) ON CONFLICT DO NOTHING RETURNING id`);
    aliasCreated = r.rows.length > 0;
  }
  const moved = await tx.execute<{ n: string }>(sql`
    WITH moved AS (
      UPDATE submissions SET unit_id = ${unit.id}, unit_level = ${unit.level}, location_status = 'resolved',
             quality_flags = array_append(quality_flags, 'location_mapped_manually')
      WHERE country_id = ${countryId} AND location_key = ${entry.location_key} AND location_status = 'quarantined'
      RETURNING 1)
    SELECT count(*) AS n FROM moved`);
  const reintegrated = Number(moved.rows[0]?.n ?? 0);
  await tx.execute(sql`UPDATE location_quarantine SET status = 'resolved', resolved_unit_id = ${unit.id}, resolved_by = ${ctx.actor.id},
    resolved_at = now(), reintegrated_count = reintegrated_count + ${reintegrated} WHERE id = ${id}`);
  await recordAudit(tx, {
    actor: auditActor(ctx.actor), countryId, projectId: entry.project_ids.length === 1 ? (entry.project_ids[0] as string) : null,
    action: "quarantine.resolve", entityType: "location_quarantine", entityId: id, ip: ctx.ip, requestId: ctx.requestId,
    previous: { status: entry.status, resolvedUnitId: entry.resolved_unit_id },
    next: { label: entry.label, unitId: unit.id, createAlias: input.createAlias, aliasCreated, reintegrated },
  });
  return { id, unitId: unit.id, reintegrated, aliasCreated };
}
