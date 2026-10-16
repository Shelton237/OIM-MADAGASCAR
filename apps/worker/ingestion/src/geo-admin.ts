import { sql } from "drizzle-orm";
import { recordAudit, ServiceError, auditActor, type Db, type Executor, type RequestContext } from "@mdp/db";
import type {
  AdminLevel,
  CreateSiteInput,
  CreateUnitInput,
  ImportBoundariesInput,
  ImportSitesInput,
  ImportUnitsInput,
} from "@mdp/shared";
import { bboxOf, invalidateGeoIndex, loadGeoIndex, locatePoint, LEVEL_DEPTH } from "./geo-resolve";
import { SITE_PRESETS, type SitePreset } from "./presets/sites";
import { normaliseKey, pgArray, similarity } from "./text";

/** Reference administration: units, name variants, boundaries, sites (R-GEO-1, R-GEO-2, R-GEO-4). Every write is audited. */

const ctxAudit = (ctx: RequestContext) => ({ actor: auditActor(ctx.actor), countryId: ctx.actor.countryId, ip: ctx.ip, requestId: ctx.requestId });

function dbError(err: unknown): never {
  const e = err as { code?: string; cause?: { code?: string; detail?: string; message?: string }; message?: string };
  const code = e.code ?? e.cause?.code;
  if (code === "23505") throw new ServiceError("conflict", "A unit or site with this code already exists");
  if (code === "23514") throw new ServiceError("validation_failed", e.cause?.message ?? e.message ?? "Invalid hierarchy");
  if (code === "23503") throw new ServiceError("validation_failed", "Referenced record does not exist");
  throw err;
}

export interface UnitView {
  id: string;
  level: AdminLevel;
  parentId: string | null;
  name: string;
  nationalCode: string | null;
  iomCode: string | null;
  dhis2OrgUnitId: string | null;
  status: string;
  aliases: string[];
  hasBoundary: boolean;
  boundary: { setId: string; source: string; vintage: string } | null;
}

type UnitSqlRow = {
  id: string; level: AdminLevel; parent_id: string | null; name: string; national_code: string | null; iom_code: string | null;
  dhis2_org_unit_id: string | null; status: string; aliases: string[] | null; has_boundary: boolean;
  bs_id: string | null; bs_source: string | null; bs_vintage: string | null;
};
const toUnitView = (r: UnitSqlRow): UnitView => ({
  id: r.id, level: r.level, parentId: r.parent_id, name: r.name, nationalCode: r.national_code, iomCode: r.iom_code,
  dhis2OrgUnitId: r.dhis2_org_unit_id, status: r.status, aliases: r.aliases ?? [], hasBoundary: r.has_boundary,
  boundary: r.bs_id ? { setId: r.bs_id, source: r.bs_source as string, vintage: r.bs_vintage as string } : null,
});

const UNIT_SELECT = sql`
  SELECT u.id, u.level, u.parent_id, u.name, u.national_code, u.iom_code, u.dhis2_org_unit_id, u.status,
         (SELECT array_agg(a.alias ORDER BY a.alias) FROM location_aliases a WHERE a.unit_id = u.id) AS aliases,
         (u.geometry IS NOT NULL) AS has_boundary, b.id AS bs_id, b.source AS bs_source, b.vintage AS bs_vintage
  FROM admin_units u LEFT JOIN boundary_sets b ON b.id = u.boundary_set_id`;

export async function getUnit(db: Executor, countryId: string, id: string): Promise<UnitView | null> {
  const r = await db.execute<UnitSqlRow>(sql`${UNIT_SELECT} WHERE u.country_id = ${countryId} AND u.id = ${id}`);
  return r.rows[0] ? toUnitView(r.rows[0]) : null;
}

export async function listUnits(
  db: Executor,
  countryId: string,
  q: { level?: AdminLevel; parentId?: string; q?: string; status?: string; limit: number; offset: number },
): Promise<{ items: UnitView[]; total: number }> {
  const conds = [sql`u.country_id = ${countryId}`];
  if (q.level) conds.push(sql`u.level = ${q.level}`);
  if (q.parentId) conds.push(sql`u.parent_id = ${q.parentId}`);
  if (q.status) conds.push(sql`u.status = ${q.status}`);
  if (q.q) {
    const like = `%${normaliseKey(q.q)}%`;
    conds.push(sql`(u.name_key LIKE ${like} OR u.national_code ILIKE ${`%${q.q}%`} OR u.iom_code ILIKE ${`%${q.q}%`}
      OR EXISTS (SELECT 1 FROM location_aliases a WHERE a.unit_id = u.id AND a.alias_key LIKE ${like}))`);
  }
  const where = sql.join(conds, sql` AND `);
  const rows = await db.execute<UnitSqlRow>(
    sql`${UNIT_SELECT} WHERE ${where} ORDER BY CASE u.level WHEN 'region' THEN 1 WHEN 'district' THEN 2 ELSE 3 END, u.name LIMIT ${q.limit} OFFSET ${q.offset}`,
  );
  const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM admin_units u WHERE ${where}`);
  return { items: rows.rows.map(toUnitView), total: Number(total.rows[0]?.n ?? 0) };
}

export interface RankedUnit {
  id: string;
  level: AdminLevel;
  name: string;
  parentName: string | null;
  score: number;
  matchedOn: string;
}

/** Units ranked by name similarity (name and accepted variants): autocomplete and quarantine suggestions. Never auto-applied. */
export async function rankUnits(
  db: Executor,
  countryId: string,
  text: string,
  opts: { level?: AdminLevel; limit?: number; minScore?: number } = {},
): Promise<RankedUnit[]> {
  const r = await db.execute<{ id: string; level: AdminLevel; name: string; parent_name: string | null; aliases: string[] | null }>(sql`
    SELECT u.id, u.level, u.name, p.name AS parent_name,
           (SELECT array_agg(a.alias) FROM location_aliases a WHERE a.unit_id = u.id) AS aliases
    FROM admin_units u LEFT JOIN admin_units p ON p.id = u.parent_id
    WHERE u.country_id = ${countryId} AND u.status = 'active' ${opts.level ? sql`AND u.level = ${opts.level}` : sql``}`);
  const key = normaliseKey(text);
  const out: RankedUnit[] = [];
  for (const u of r.rows) {
    let best = similarity(text, u.name);
    let matchedOn = u.name;
    for (const a of u.aliases ?? []) {
      const s = similarity(text, a);
      if (s > best) {
        best = s;
        matchedOn = a;
      }
    }
    // Prefix / substring typed in an autocomplete box counts even when the Dice score is low.
    if (key && normaliseKey(u.name).includes(key)) best = Math.max(best, 0.6 + Math.min(0.3, key.length / 100));
    if (best >= (opts.minScore ?? 0.3)) out.push({ id: u.id, level: u.level, name: u.name, parentName: u.parent_name, score: Math.round(best * 1000) / 1000, matchedOn });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, opts.limit ?? 10);
}

export async function createUnit(db: Db, ctx: RequestContext, input: CreateUnitInput): Promise<UnitView> {
  const countryId = ctx.actor.countryId;
  try {
    const id = await db.transaction(async (tx) => {
      if (input.parentId) {
        const p = await tx.execute(sql`SELECT 1 FROM admin_units WHERE id = ${input.parentId} AND country_id = ${countryId}`);
        if (!p.rows.length) throw new ServiceError("validation_failed", "Parent unit not found");
      }
      const r = await tx.execute<{ id: string }>(sql`
        INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, iom_code, dhis2_org_unit_id)
        VALUES (${countryId}, ${input.level}, ${input.parentId ?? null}, ${input.name}, ${normaliseKey(input.name)},
                ${input.nationalCode ?? null}, ${input.iomCode ?? null}, ${input.dhis2OrgUnitId ?? null}) RETURNING id`);
      const unitId = r.rows[0]!.id;
      for (const alias of input.aliases) {
        await tx.execute(sql`INSERT INTO location_aliases (country_id, unit_id, alias, alias_key, source, created_by)
          VALUES (${countryId}, ${unitId}, ${alias}, ${normaliseKey(alias)}, 'manual', ${ctx.actor.id}) ON CONFLICT DO NOTHING`);
      }
      await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.unit.create", entityType: "admin_unit", entityId: unitId, next: input });
      return unitId;
    });
    invalidateGeoIndex(countryId);
    return (await getUnit(db, countryId, id))!;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    return dbError(err);
  }
}

export async function updateUnit(
  db: Db,
  ctx: RequestContext,
  id: string,
  patch: { name?: string; parentId?: string | null; nationalCode?: string | null; iomCode?: string | null; dhis2OrgUnitId?: string | null; status?: "active" | "retired" },
): Promise<UnitView> {
  const countryId = ctx.actor.countryId;
  try {
    await db.transaction(async (tx) => {
      const before = await getUnit(tx, countryId, id);
      if (!before) throw new ServiceError("not_found", "Unit not found");
      const next = {
        name: patch.name ?? before.name,
        parentId: patch.parentId === undefined ? before.parentId : patch.parentId,
        nationalCode: patch.nationalCode === undefined ? before.nationalCode : patch.nationalCode,
        iomCode: patch.iomCode === undefined ? before.iomCode : patch.iomCode,
        dhis2OrgUnitId: patch.dhis2OrgUnitId === undefined ? before.dhis2OrgUnitId : patch.dhis2OrgUnitId,
        status: patch.status ?? before.status,
      };
      await tx.execute(sql`UPDATE admin_units SET name = ${next.name}, name_key = ${normaliseKey(next.name)}, parent_id = ${next.parentId},
        national_code = ${next.nationalCode}, iom_code = ${next.iomCode}, dhis2_org_unit_id = ${next.dhis2OrgUnitId},
        status = ${next.status}, updated_at = now() WHERE id = ${id} AND country_id = ${countryId}`);
      await recordAudit(tx, {
        ...ctxAudit(ctx), action: "geo.unit.update", entityType: "admin_unit", entityId: id,
        previous: { name: before.name, parentId: before.parentId, nationalCode: before.nationalCode, iomCode: before.iomCode, dhis2OrgUnitId: before.dhis2OrgUnitId, status: before.status },
        next,
      });
    });
    invalidateGeoIndex(countryId);
    return (await getUnit(db, countryId, id))!;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    return dbError(err);
  }
}

export async function addUnitAlias(db: Db, ctx: RequestContext, unitId: string, alias: string, source: "manual" | "import" | "quarantine" = "manual"): Promise<UnitView> {
  const countryId = ctx.actor.countryId;
  await db.transaction(async (tx) => {
    if (!(await getUnit(tx, countryId, unitId))) throw new ServiceError("not_found", "Unit not found");
    const r = await tx.execute(sql`INSERT INTO location_aliases (country_id, unit_id, alias, alias_key, source, created_by)
      VALUES (${countryId}, ${unitId}, ${alias}, ${normaliseKey(alias)}, ${source}, ${ctx.actor.id}) ON CONFLICT DO NOTHING RETURNING id`);
    if (!r.rows.length) throw new ServiceError("conflict", "This name variant already exists for the unit");
    await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.alias.add", entityType: "admin_unit", entityId: unitId, next: { alias, source } });
  });
  invalidateGeoIndex(countryId);
  return (await getUnit(db, countryId, unitId))!;
}

export async function removeUnitAlias(db: Db, ctx: RequestContext, unitId: string, aliasId: string): Promise<void> {
  const countryId = ctx.actor.countryId;
  await db.transaction(async (tx) => {
    const r = await tx.execute<{ alias: string }>(
      sql`DELETE FROM location_aliases WHERE id = ${aliasId} AND unit_id = ${unitId} AND country_id = ${countryId} RETURNING alias`,
    );
    if (!r.rows.length) throw new ServiceError("not_found", "Name variant not found");
    await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.alias.remove", entityType: "admin_unit", entityId: unitId, previous: { alias: r.rows[0]!.alias } });
  });
  invalidateGeoIndex(countryId);
}

export async function listUnitAliases(db: Executor, countryId: string, unitId: string) {
  const r = await db.execute<{ id: string; alias: string; source: string }>(
    sql`SELECT id, alias, source FROM location_aliases WHERE country_id = ${countryId} AND unit_id = ${unitId} ORDER BY alias`,
  );
  return r.rows;
}

export interface ImportUnitsResult {
  created: number;
  updated: number;
  /** Rows matching an existing unit whose values are already identical: nothing is written for them. */
  unchanged: number;
  aliasesAdded: number;
  /** `row` is the 1-based position of the row in the request body. */
  errors: { row: number; message: string }[];
  /** True when nothing was kept (the transaction was rolled back on purpose). */
  dryRun: boolean;
}

/** Thrown at the end of a dry run to roll the transaction back once the counts are known. */
class DryRunRollback extends Error {}

type UnitState = { parentId: string | null; name: string; nationalCode: string | null; iomCode: string | null; dhis2OrgUnitId: string | null };

/**
 * CSV / JSON import of the reference. Rows are matched on (level, national code), else on (level, name, parent).
 * A matched row whose values are already identical is counted `unchanged` and not written.
 * With `dryRun`, every row is applied inside a transaction that is then rolled back: the counts and per-row errors
 * are those the real import would give, and nothing is kept (no audit row either).
 */
export async function importUnits(db: Db, ctx: RequestContext, input: ImportUnitsInput, opts: { dryRun?: boolean } = {}): Promise<ImportUnitsResult> {
  const countryId = ctx.actor.countryId;
  const dryRun = opts.dryRun === true;
  const result: ImportUnitsResult = { created: 0, updated: 0, unchanged: 0, aliasesAdded: 0, errors: [], dryRun };
  try {
    await db.transaction(async (tx) => {
      const existing = await tx.execute<{
        id: string; level: AdminLevel; national_code: string | null; name: string; name_key: string; parent_id: string | null;
        iom_code: string | null; dhis2_org_unit_id: string | null;
      }>(sql`SELECT id, level, national_code, name, name_key, parent_id, iom_code, dhis2_org_unit_id FROM admin_units WHERE country_id = ${countryId}`);
      const byCode = new Map<string, string>();
      const byName = new Map<string, string>();
      const state = new Map<string, UnitState>();
      for (const u of existing.rows) {
        if (u.national_code) byCode.set(`${u.level}|${u.national_code}`, u.id);
        byName.set(`${u.level}|${u.name_key}|${u.parent_id ?? ""}`, u.id);
        state.set(u.id, { parentId: u.parent_id, name: u.name, nationalCode: u.national_code, iomCode: u.iom_code, dhis2OrgUnitId: u.dhis2_org_unit_id });
      }
      const order = input.rows.map((r, i) => ({ r, i })).sort((a, b) => LEVEL_DEPTH[a.r.level] - LEVEL_DEPTH[b.r.level]);
      for (const { r, i } of order) {
        try {
          let parentId: string | null = null;
          if (r.level !== "region") {
            const parentLevel: AdminLevel = r.level === "district" ? "region" : "district";
            parentId = r.parentCode ? (byCode.get(`${parentLevel}|${r.parentCode}`) ?? null) : null;
            if (!parentId) throw new Error(`Parent ${parentLevel} with code "${r.parentCode ?? ""}" not found`);
          }
          const nameKey = normaliseKey(r.name);
          let id = (r.nationalCode && byCode.get(`${r.level}|${r.nationalCode}`)) || byName.get(`${r.level}|${nameKey}|${parentId ?? ""}`) || null;
          await tx.execute(sql`SAVEPOINT import_row`);
          try {
            if (id) {
              const before = state.get(id);
              const next: UnitState = {
                parentId,
                name: r.name,
                nationalCode: r.nationalCode ?? before?.nationalCode ?? null,
                iomCode: r.iomCode ?? before?.iomCode ?? null,
                dhis2OrgUnitId: r.dhis2OrgUnitId ?? before?.dhis2OrgUnitId ?? null,
              };
              const same =
                before !== undefined && before.parentId === next.parentId && before.name === next.name && before.nationalCode === next.nationalCode &&
                before.iomCode === next.iomCode && before.dhis2OrgUnitId === next.dhis2OrgUnitId;
              if (same) {
                result.unchanged++;
              } else {
                await tx.execute(sql`UPDATE admin_units SET name = ${r.name}, name_key = ${nameKey}, parent_id = ${parentId},
                  national_code = COALESCE(${r.nationalCode ?? null}, national_code), iom_code = COALESCE(${r.iomCode ?? null}, iom_code),
                  dhis2_org_unit_id = COALESCE(${r.dhis2OrgUnitId ?? null}, dhis2_org_unit_id), updated_at = now() WHERE id = ${id}`);
                state.set(id, next);
                result.updated++;
              }
            } else {
              const ins = await tx.execute<{ id: string }>(sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, iom_code, dhis2_org_unit_id)
                VALUES (${countryId}, ${r.level}, ${parentId}, ${r.name}, ${nameKey}, ${r.nationalCode ?? null}, ${r.iomCode ?? null}, ${r.dhis2OrgUnitId ?? null}) RETURNING id`);
              id = ins.rows[0]!.id;
              state.set(id, { parentId, name: r.name, nationalCode: r.nationalCode ?? null, iomCode: r.iomCode ?? null, dhis2OrgUnitId: r.dhis2OrgUnitId ?? null });
              result.created++;
            }
            await tx.execute(sql`RELEASE SAVEPOINT import_row`);
          } catch (e) {
            await tx.execute(sql`ROLLBACK TO SAVEPOINT import_row`);
            throw e;
          }
          if (r.nationalCode) byCode.set(`${r.level}|${r.nationalCode}`, id);
          byName.set(`${r.level}|${nameKey}|${parentId ?? ""}`, id);
          for (const alias of r.aliases ?? []) {
            const a = await tx.execute(sql`INSERT INTO location_aliases (country_id, unit_id, alias, alias_key, source, created_by)
              VALUES (${countryId}, ${id}, ${alias}, ${normaliseKey(alias)}, 'import', ${ctx.actor.id}) ON CONFLICT DO NOTHING RETURNING id`);
            result.aliasesAdded += a.rows.length;
          }
        } catch (e) {
          result.errors.push({ row: i + 1, message: (e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message });
        }
      }
      result.errors.sort((a, b) => a.row - b.row);
      if (dryRun) throw new DryRunRollback();
      await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.units.import", entityType: "admin_unit", entityId: null, next: { rows: input.rows.length, ...result, errors: result.errors.length } });
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return result;
    throw err;
  }
  invalidateGeoIndex(countryId);
  return result;
}

/** Codes of the reference, light enough to compare a whole file against before sending it (boundary and site imports). */
export async function listUnitCodes(
  db: Executor,
  countryId: string,
  level?: AdminLevel,
): Promise<{ id: string; level: AdminLevel; code: string; name: string; status: string; hasBoundary: boolean }[]> {
  const r = await db.execute<{ id: string; level: AdminLevel; national_code: string; name: string; status: string; has_boundary: boolean }>(sql`
    SELECT id, level, national_code, name, status, (geometry IS NOT NULL) AS has_boundary FROM admin_units
    WHERE country_id = ${countryId} AND national_code IS NOT NULL ${level ? sql`AND level = ${level}` : sql``}
    ORDER BY CASE level WHEN 'region' THEN 1 WHEN 'district' THEN 2 ELSE 3 END, national_code`);
  return r.rows.map((u) => ({ id: u.id, level: u.level, code: u.national_code, name: u.name, status: u.status, hasBoundary: u.has_boundary }));
}

export interface GeoCoverage {
  /** Per level. Boundary and code counts are over active units (retired units need neither). */
  levels: { level: AdminLevel; total: number; active: number; withBoundary: number; withoutBoundary: number; withoutCode: number }[];
  sites: { total: number; active: number; withoutUnit: number; withoutCoordinates: number };
  currentBoundarySet: { id: string; name: string; source: string; vintage: string } | null;
}

/** Completeness of the reference: units per level, units without boundary, sites without unit or coordinates. */
export async function geoCoverage(db: Executor, countryId: string): Promise<GeoCoverage> {
  const u = await db.execute<{ level: AdminLevel; total: string; active: string; with_boundary: string; without_code: string }>(sql`
    SELECT level, count(*) AS total, count(*) FILTER (WHERE status = 'active') AS active,
           count(*) FILTER (WHERE status = 'active' AND geometry IS NOT NULL) AS with_boundary,
           count(*) FILTER (WHERE status = 'active' AND national_code IS NULL) AS without_code
    FROM admin_units WHERE country_id = ${countryId} GROUP BY level`);
  const byLevel = new Map(u.rows.map((r) => [r.level, r]));
  const levels = (["region", "district", "commune"] as const).map((level) => {
    const r = byLevel.get(level);
    const active = Number(r?.active ?? 0);
    const withBoundary = Number(r?.with_boundary ?? 0);
    return { level, total: Number(r?.total ?? 0), active, withBoundary, withoutBoundary: active - withBoundary, withoutCode: Number(r?.without_code ?? 0) };
  });
  // Coordinates are mandatory in the table; (0, 0) is the usual placeholder of a site whose position is unknown.
  const s = await db.execute<{ total: string; active: string; without_unit: string; without_coordinates: string }>(sql`
    SELECT count(*) AS total, count(*) FILTER (WHERE active) AS active, count(*) FILTER (WHERE unit_id IS NULL) AS without_unit,
           count(*) FILTER (WHERE latitude = 0 AND longitude = 0) AS without_coordinates
    FROM sites WHERE country_id = ${countryId}`);
  const sr = s.rows[0];
  const b = await db.execute<{ id: string; name: string; source: string; vintage: string }>(
    sql`SELECT id, name, source, vintage FROM boundary_sets WHERE country_id = ${countryId} AND is_current LIMIT 1`,
  );
  return {
    levels,
    sites: {
      total: Number(sr?.total ?? 0),
      active: Number(sr?.active ?? 0),
      withoutUnit: Number(sr?.without_unit ?? 0),
      withoutCoordinates: Number(sr?.without_coordinates ?? 0),
    },
    currentBoundarySet: b.rows[0] ?? null,
  };
}

// ---- Boundaries (R-GEO-4) -------------------------------------------------------------------------------------

export interface BoundaryImportResult {
  boundarySetId: string;
  attached: number;
  unmatchedCodes: string[];
  sitesReassigned: number;
}

/**
 * Imports one boundary file as a new boundary set or, with `appendTo`, one more chunk of a set created by an earlier
 * call, so that a large file can be sent in several requests. When appending, the set metadata of the body is
 * ignored and the current-set flag stays as the first chunk left it.
 */
export async function importBoundaries(
  db: Db,
  ctx: RequestContext,
  input: ImportBoundariesInput,
  opts: { appendTo?: string } = {},
): Promise<BoundaryImportResult> {
  const countryId = ctx.actor.countryId;
  const out = await db.transaction(async (tx) => {
    let setId: string;
    if (opts.appendTo) {
      const found = await tx.execute<{ id: string }>(sql`SELECT id FROM boundary_sets WHERE id = ${opts.appendTo} AND country_id = ${countryId}`);
      if (!found.rows.length) throw new ServiceError("not_found", "Boundary set not found");
      setId = found.rows[0]!.id;
    } else {
      if (input.makeCurrent) await tx.execute(sql`UPDATE boundary_sets SET is_current = false WHERE country_id = ${countryId} AND is_current`);
      const set = await tx.execute<{ id: string }>(sql`INSERT INTO boundary_sets (country_id, name, source, vintage, licence, notes, is_current, imported_by)
        VALUES (${countryId}, ${input.name}, ${input.source}, ${input.vintage}, ${input.licence ?? null}, ${input.notes ?? null}, ${input.makeCurrent}, ${ctx.actor.id}) RETURNING id`);
      setId = set.rows[0]!.id;
    }
    let attached = 0;
    const unmatched: string[] = [];
    for (const f of input.features) {
      const code = String(f.properties?.[input.codeProperty] ?? "").trim();
      if (!code) {
        unmatched.push("(no code)");
        continue;
      }
      const bbox = bboxOf(f.geometry);
      const r = await tx.execute(sql`UPDATE admin_units SET geometry = ${JSON.stringify(f.geometry)}::jsonb, bbox = ${bbox ? pgArray(bbox) : null}::double precision[],
        boundary_set_id = ${setId}, updated_at = now()
        WHERE country_id = ${countryId} AND level = ${input.level} AND national_code = ${code} RETURNING id`);
      if (r.rows.length) attached++;
      else unmatched.push(code);
    }
    await recordAudit(tx, {
      ...ctxAudit(ctx), action: opts.appendTo ? "geo.boundaries.append" : "geo.boundaries.import", entityType: "boundary_set", entityId: setId,
      next: { name: input.name, source: input.source, vintage: input.vintage, level: input.level, features: input.features.length, attached, unmatched: unmatched.length },
    });
    return { setId, attached, unmatched };
  });
  invalidateGeoIndex(countryId);
  const sitesReassigned = await reassignSites(db, countryId);
  return { boundarySetId: out.setId, attached: out.attached, unmatchedCodes: out.unmatched, sitesReassigned };
}

export async function listBoundarySets(db: Executor, countryId: string) {
  const r = await db.execute<{ id: string; name: string; source: string; vintage: string; licence: string | null; is_current: boolean; imported_at: Date; units: string }>(sql`
    SELECT b.id, b.name, b.source, b.vintage, b.licence, b.is_current, b.imported_at,
           (SELECT count(*) FROM admin_units u WHERE u.boundary_set_id = b.id) AS units
    FROM boundary_sets b WHERE b.country_id = ${countryId} ORDER BY b.imported_at DESC`);
  return r.rows.map((b) => ({ id: b.id, name: b.name, source: b.source, vintage: b.vintage, licence: b.licence, isCurrent: b.is_current, importedAt: b.imported_at, units: Number(b.units) }));
}

// ---- Sites (R-GEO-2) ------------------------------------------------------------------------------------------

export interface SiteView {
  id: string; code: string; name: string; type: string; latitude: number; longitude: number;
  unitId: string | null; unitName: string | null; unitAssignment: string; iomCode: string | null; dhis2OrgUnitId: string | null; active: boolean;
  /** Other codes or names forms use for this site (`location_aliases.site_id`); `place.siteField` resolves through them. */
  aliases: string[];
}
type SiteSqlRow = {
  id: string; code: string; name: string; type: string; latitude: number; longitude: number; unit_id: string | null; unit_name: string | null;
  unit_assignment: string; iom_code: string | null; dhis2_org_unit_id: string | null; active: boolean; aliases: string[] | null;
};
const toSiteView = (r: SiteSqlRow): SiteView => ({
  id: r.id, code: r.code, name: r.name, type: r.type, latitude: r.latitude, longitude: r.longitude, unitId: r.unit_id, unitName: r.unit_name,
  unitAssignment: r.unit_assignment, iomCode: r.iom_code, dhis2OrgUnitId: r.dhis2_org_unit_id, active: r.active, aliases: r.aliases ?? [],
});
const SITE_SELECT = sql`SELECT s.id, s.code, s.name, s.type, s.latitude, s.longitude, s.unit_id, u.name AS unit_name, s.unit_assignment,
  s.iom_code, s.dhis2_org_unit_id, s.active,
  (SELECT array_agg(a.alias ORDER BY a.alias) FROM location_aliases a WHERE a.site_id = s.id) AS aliases
  FROM sites s LEFT JOIN admin_units u ON u.id = s.unit_id`;

/** Records name variants of a site; duplicates are ignored. Returns how many were added. */
async function addSiteAliases(tx: Executor, countryId: string, siteId: string, aliases: readonly string[], createdBy: string | null): Promise<number> {
  let added = 0;
  for (const alias of new Set(aliases.map((a) => a.trim()).filter(Boolean))) {
    const key = normaliseKey(alias);
    if (!key) continue;
    const r = await tx.execute(sql`INSERT INTO location_aliases (country_id, site_id, alias, alias_key, source, created_by)
      VALUES (${countryId}, ${siteId}, ${alias}, ${key}, 'manual', ${createdBy}) ON CONFLICT DO NOTHING RETURNING id`);
    added += r.rows.length;
  }
  return added;
}

export async function getSite(db: Executor, countryId: string, id: string): Promise<SiteView | null> {
  const r = await db.execute<SiteSqlRow>(sql`${SITE_SELECT} WHERE s.country_id = ${countryId} AND s.id = ${id}`);
  return r.rows[0] ? toSiteView(r.rows[0]) : null;
}

export async function listSites(
  db: Executor,
  countryId: string,
  q: { type?: string; unitId?: string; q?: string; unattached?: boolean; limit: number; offset: number },
): Promise<{ items: SiteView[]; total: number }> {
  const conds = [sql`s.country_id = ${countryId}`];
  if (q.type) conds.push(sql`s.type = ${q.type}`);
  if (q.unitId) conds.push(sql`s.unit_id = ${q.unitId}`);
  if (q.unattached) conds.push(sql`s.unit_id IS NULL`);
  if (q.q) conds.push(sql`(s.name_key LIKE ${`%${normaliseKey(q.q)}%`} OR s.code ILIKE ${`%${q.q}%`})`);
  const where = sql.join(conds, sql` AND `);
  const rows = await db.execute<SiteSqlRow>(sql`${SITE_SELECT} WHERE ${where} ORDER BY s.name LIMIT ${q.limit} OFFSET ${q.offset}`);
  const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM sites s WHERE ${where}`);
  return { items: rows.rows.map(toSiteView), total: Number(total.rows[0]?.n ?? 0) };
}

/** Unit containing a point (point in polygon). `null` when no boundary covers it. */
async function containingUnit(db: Executor, countryId: string, lat: number, lon: number): Promise<string | null> {
  const index = await loadGeoIndex(db, countryId, { fresh: true });
  return (await locatePoint(db, index, countryId, lon, lat))?.id ?? null;
}

export async function createSite(db: Db, ctx: RequestContext, input: CreateSiteInput): Promise<SiteView> {
  const countryId = ctx.actor.countryId;
  try {
    const id = await db.transaction(async (tx) => {
      let unitId = input.unitId ?? null;
      let assignment: "auto" | "manual" | "none" = unitId ? "manual" : "none";
      if (!unitId) {
        unitId = await containingUnit(tx, countryId, input.latitude, input.longitude);
        assignment = unitId ? "auto" : "none";
      }
      const r = await tx.execute<{ id: string }>(sql`INSERT INTO sites (country_id, code, name, name_key, type, latitude, longitude, unit_id, unit_assignment, iom_code, dhis2_org_unit_id)
        VALUES (${countryId}, ${input.code}, ${input.name}, ${normaliseKey(input.name)}, ${input.type ?? "other"}, ${input.latitude}, ${input.longitude},
                ${unitId}, ${assignment}, ${input.iomCode ?? null}, ${input.dhis2OrgUnitId ?? null}) RETURNING id`);
      await addSiteAliases(tx, countryId, r.rows[0]!.id, input.aliases ?? [], ctx.actor.id);
      await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.site.create", entityType: "site", entityId: r.rows[0]!.id, next: { ...input, unitId, assignment } });
      return r.rows[0]!.id;
    });
    invalidateGeoIndex(countryId);
    return (await getSite(db, countryId, id))!;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    return dbError(err);
  }
}

export async function updateSite(
  db: Db,
  ctx: RequestContext,
  id: string,
  patch: { name?: string; type?: string; latitude?: number; longitude?: number; unitId?: string | null; iomCode?: string | null; dhis2OrgUnitId?: string | null; active?: boolean },
): Promise<SiteView> {
  const countryId = ctx.actor.countryId;
  try {
    await db.transaction(async (tx) => {
      const before = await getSite(tx, countryId, id);
      if (!before) throw new ServiceError("not_found", "Site not found");
      const lat = patch.latitude ?? before.latitude;
      const lon = patch.longitude ?? before.longitude;
      let unitId = before.unitId;
      let assignment = before.unitAssignment;
      if (patch.unitId !== undefined) {
        unitId = patch.unitId;
        assignment = patch.unitId ? "manual" : "none";
        if (!patch.unitId) {
          unitId = await containingUnit(tx, countryId, lat, lon);
          assignment = unitId ? "auto" : "none";
        }
      } else if ((patch.latitude !== undefined || patch.longitude !== undefined) && assignment !== "manual") {
        unitId = await containingUnit(tx, countryId, lat, lon);
        assignment = unitId ? "auto" : "none";
      }
      const name = patch.name ?? before.name;
      await tx.execute(sql`UPDATE sites SET name = ${name}, name_key = ${normaliseKey(name)}, type = ${patch.type ?? before.type},
        latitude = ${lat}, longitude = ${lon}, unit_id = ${unitId}, unit_assignment = ${assignment},
        iom_code = ${patch.iomCode === undefined ? before.iomCode : patch.iomCode},
        dhis2_org_unit_id = ${patch.dhis2OrgUnitId === undefined ? before.dhis2OrgUnitId : patch.dhis2OrgUnitId},
        active = ${patch.active ?? before.active}, updated_at = now() WHERE id = ${id} AND country_id = ${countryId}`);
      await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.site.update", entityType: "site", entityId: id, previous: before, next: { ...patch, unitId, assignment } });
    });
    invalidateGeoIndex(countryId);
    return (await getSite(db, countryId, id))!;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    return dbError(err);
  }
}

export interface ImportSitesResult {
  created: number;
  updated: number;
  aliasesAdded: number;
  preset: string | null;
}

/** Site sets bundled with the platform, for the console and `POST /sites/import { preset }`. */
export function listSitePresets(): { key: string; label: SitePreset["label"]; sites: number }[] {
  return SITE_PRESETS.map((p) => ({ key: p.key, label: p.label, sites: p.sites.length }));
}

/**
 * Creates or updates monitoring sites in bulk (R-GEO-2), from explicit rows or from a bundled preset. Rows are matched
 * on `code`: an existing site gets the new name, type, position and codes (its manual unit attachment is kept, an
 * automatic one is recomputed when the position changed) and its aliases are completed. One audit event per site.
 */
export async function importSites(db: Db, ctx: RequestContext, input: ImportSitesInput): Promise<ImportSitesResult> {
  const countryId = ctx.actor.countryId;
  let rows: CreateSiteInput[];
  if (input.preset) {
    const preset = SITE_PRESETS.find((p) => p.key === input.preset);
    if (!preset) throw new ServiceError("not_found", `Unknown site preset '${input.preset}'`);
    rows = preset.sites;
  } else rows = input.rows ?? [];
  const result: ImportSitesResult = { created: 0, updated: 0, aliasesAdded: 0, preset: input.preset ?? null };
  try {
    await db.transaction(async (tx) => {
      for (const row of rows) {
        const existing = await tx.execute<{ id: string; latitude: number; longitude: number; unit_id: string | null; unit_assignment: string }>(
          sql`SELECT id, latitude, longitude, unit_id, unit_assignment FROM sites WHERE country_id = ${countryId} AND code = ${row.code}`,
        );
        const before = existing.rows[0];
        if (!before) {
          let unitId = row.unitId ?? null;
          let assignment: "auto" | "manual" | "none" = unitId ? "manual" : "none";
          if (!unitId) {
            unitId = await containingUnit(tx, countryId, row.latitude, row.longitude);
            assignment = unitId ? "auto" : "none";
          }
          const r = await tx.execute<{ id: string }>(sql`INSERT INTO sites (country_id, code, name, name_key, type, latitude, longitude, unit_id, unit_assignment, iom_code, dhis2_org_unit_id)
            VALUES (${countryId}, ${row.code}, ${row.name}, ${normaliseKey(row.name)}, ${row.type ?? "other"}, ${row.latitude}, ${row.longitude},
                    ${unitId}, ${assignment}, ${row.iomCode ?? null}, ${row.dhis2OrgUnitId ?? null}) RETURNING id`);
          result.aliasesAdded += await addSiteAliases(tx, countryId, r.rows[0]!.id, row.aliases ?? [], ctx.actor.id);
          await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.site.create", entityType: "site", entityId: r.rows[0]!.id, next: { ...row, unitId, assignment, source: input.preset ?? "import" } });
          result.created++;
          continue;
        }
        const moved = before.latitude !== row.latitude || before.longitude !== row.longitude;
        let unitId = before.unit_id;
        let assignment = before.unit_assignment;
        if (row.unitId) {
          unitId = row.unitId;
          assignment = "manual";
        } else if (assignment !== "manual" && (moved || !unitId)) {
          unitId = await containingUnit(tx, countryId, row.latitude, row.longitude);
          assignment = unitId ? "auto" : "none";
        }
        await tx.execute(sql`UPDATE sites SET name = ${row.name}, name_key = ${normaliseKey(row.name)}, type = ${row.type ?? "other"},
          latitude = ${row.latitude}, longitude = ${row.longitude}, unit_id = ${unitId}, unit_assignment = ${assignment},
          iom_code = COALESCE(${row.iomCode ?? null}, iom_code), dhis2_org_unit_id = COALESCE(${row.dhis2OrgUnitId ?? null}, dhis2_org_unit_id),
          updated_at = now() WHERE id = ${before.id}`);
        result.aliasesAdded += await addSiteAliases(tx, countryId, before.id, row.aliases ?? [], ctx.actor.id);
        await recordAudit(tx, { ...ctxAudit(ctx), action: "geo.site.update", entityType: "site", entityId: before.id, previous: before, next: { ...row, unitId, assignment, source: input.preset ?? "import" } });
        result.updated++;
      }
    });
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    return dbError(err);
  }
  invalidateGeoIndex(countryId);
  return result;
}

/** Re-runs point in polygon for every site that was not attached by hand (after a new boundary release). */
export async function reassignSites(db: Db, countryId: string): Promise<number> {
  const index = await loadGeoIndex(db, countryId, { fresh: true });
  const rows = await db.execute<{ id: string; latitude: number; longitude: number; unit_id: string | null }>(
    sql`SELECT id, latitude, longitude, unit_id FROM sites WHERE country_id = ${countryId} AND unit_assignment <> 'manual'`,
  );
  let changed = 0;
  for (const s of rows.rows) {
    const hit = await locatePoint(db, index, countryId, s.longitude, s.latitude);
    const unitId = hit?.id ?? null;
    if (unitId !== s.unit_id) {
      await db.execute(sql`UPDATE sites SET unit_id = ${unitId}, unit_assignment = ${unitId ? "auto" : "none"}, updated_at = now() WHERE id = ${s.id}`);
      changed++;
    }
  }
  invalidateGeoIndex(countryId);
  return changed;
}
