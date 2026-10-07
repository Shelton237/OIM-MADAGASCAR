import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import { DEFAULT_QUERY_STATES, type DatasetState, type FilterNode, type Grain, type UnitLevel } from "@mdp/shared";
import { fieldText } from "./filter";
import { sitesById, unitsById } from "./geo";
import type { IndicatorRecord } from "./indicators";
import { recordConditions } from "./metrics";
import { minCellSize, type ResolvedFilters } from "./read";
import { PRODUCTION_SOURCE, rel, rows, textArray, uuidArray, type SourceRelations } from "./source";
import { compileFilter } from "./filter";

/**
 * "Drill to data" (R-DB-5). Two levels:
 *  - aggregate: the daily aggregate rows behind a widget, with the small-cell floor applied (default, R-NF-13);
 *  - records: the observations, restricted to the fields the indicator lists in `drilldownFields`. The caller must
 *    hold a record-level permission and the access is audited by the route.
 */

export interface DrillColumn {
  key: string;
  label: string;
}
export interface DrillResult {
  mode: "aggregate" | "records";
  columns: DrillColumn[];
  rows: Record<string, unknown>[];
  total: number;
  limit: number;
  offset: number;
}

export interface DrillOptions {
  src?: SourceRelations;
  level: UnitLevel;
  unitIds?: readonly string[];
  siteIds?: readonly string[];
  category?: string | null;
  limit: number;
  offset: number;
}

export async function drillAggregate(db: Executor, ind: IndicatorRecord, f: ResolvedFilters, o: DrillOptions): Promise<DrillResult> {
  const src = o.src ?? PRODUCTION_SOURCE;
  const min = await minCellSize(db, ind.project_id);
  const where: SQL[] = [sql`a.indicator_id = ${ind.id}::uuid`, sql`a.grain = ${f.grain}::text`, sql`a.unit_level = ${o.level}::text`, sql`a.state = ANY(${textArray(f.states)})`];
  if (f.from) where.push(sql`a.period_start >= ${f.from}::date`);
  if (f.to) where.push(sql`a.period_start <= ${f.to}::date`);
  if (o.unitIds?.length) where.push(sql`a.unit_id = ANY(${uuidArray(o.unitIds)})`);
  if (o.siteIds?.length) where.push(sql`a.site_id = ANY(${uuidArray(o.siteIds)})`);
  if (ind.kind === "breakdown") where.push(o.category ? sql`a.category = ${o.category}` : sql`a.category <> '__base__'`);
  const w = sql.join(where, sql` AND `);
  const list = await rows<{ period: string; unit_id: string | null; site_id: string | null; state: DatasetState; category: string; value: number; denominator: number | null; n: number }>(
    db,
    sql`SELECT a.period_start::text AS period, a.unit_id, a.site_id, a.state, a.category, a.value::float8 AS value, a.denominator::float8 AS denominator, a.n_records AS n
        FROM indicator_aggregates a WHERE ${w} ORDER BY a.period_start DESC, a.unit_id NULLS FIRST, a.site_id NULLS FIRST, a.state, a.category LIMIT ${o.limit} OFFSET ${o.offset}`,
  );
  const [tot] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM indicator_aggregates a WHERE ${w}`);
  const units = await unitsById(db, src, list.map((r) => r.unit_id).filter((x): x is string => Boolean(x)));
  const sites = await sitesById(db, src, list.map((r) => r.site_id).filter((x): x is string => Boolean(x)));
  const out = list.map((r) => {
    const small = o.level !== "country" && min > 0 && r.n < min;
    return {
      period: r.period,
      unit: r.unit_id ? (units.get(r.unit_id)?.name ?? r.unit_id) : null,
      site: r.site_id ? (sites.get(r.site_id)?.name ?? r.site_id) : null,
      state: r.state,
      category: r.category || null,
      value: small ? null : r.value,
      denominator: small ? null : r.denominator,
      nRecords: small ? null : r.n,
      suppressed: small,
    };
  });
  return {
    mode: "aggregate",
    columns: ["period", "unit", "site", "state", "category", "value", "denominator", "nRecords"].map((k) => ({ key: k, label: k })),
    rows: out,
    total: tot?.n ?? 0,
    limit: o.limit,
    offset: o.offset,
  };
}

export async function drillRecords(
  db: Executor,
  ind: IndicatorRecord,
  f: ResolvedFilters & { fields: FilterNode | null },
  o: DrillOptions,
): Promise<DrillResult> {
  const src = o.src ?? PRODUCTION_SOURCE;
  const obs = rel(src.observations);
  const O = sql.raw("o");
  const where: SQL[] = [sql`o.project_id = ${ind.project_id}::uuid`, sql`o.state <> 'rejected'`, sql`o.state = ANY(${textArray(f.states.length ? f.states : DEFAULT_QUERY_STATES)})`];
  if (ind.form_key) where.push(sql`o.form_key = ${ind.form_key}::text`);
  if (f.formKey) where.push(sql`o.form_key = ${f.formKey}::text`);
  if (f.from) where.push(sql`o.observed_on >= ${f.from}::date`);
  if (f.to) where.push(sql`o.observed_on <= ${f.to}::date`);
  if (f.fields) where.push(compileFilter(f.fields, O));
  if (o.siteIds?.length) where.push(sql`o.site_id = ANY(${uuidArray(o.siteIds)})`);
  if (o.unitIds?.length) {
    const ids = uuidArray(o.unitIds);
    where.push(sql`(o.region_id = ANY(${ids}) OR o.district_id = ANY(${ids}) OR o.commune_id = ANY(${ids}))`);
  }
  where.push(...recordConditions(ind.definition, o.category));
  const w = sql.join(where, sql` AND `);

  const fields = ind.drilldown_fields;
  const extra = fields.map((fld, i) => sql`${fieldText(O, fld)} AS ${sql.raw(`f${i}`)}`);
  const list = await rows<Record<string, unknown>>(
    db,
    sql`SELECT o.id, o.observed_at, o.observed_on::text AS observed_on, o.form_key, o.state, o.region_id, o.district_id, o.commune_id, o.site_id
          ${extra.length ? sql`, ${sql.join(extra, sql`, `)}` : sql``}
        FROM ${obs} o WHERE ${w} ORDER BY o.observed_at DESC, o.id LIMIT ${o.limit} OFFSET ${o.offset}`,
  );
  const [tot] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM ${obs} o WHERE ${w}`);
  const unitIds = list.flatMap((r) => [r.region_id, r.district_id, r.commune_id]).filter((x): x is string => typeof x === "string");
  const units = await unitsById(db, src, unitIds);
  const sites = await sitesById(db, src, list.map((r) => r.site_id).filter((x): x is string => typeof x === "string"));
  const out = list.map((r) => {
    const rec: Record<string, unknown> = {
      id: r.id,
      observedAt: r.observed_at instanceof Date ? r.observed_at.toISOString() : r.observed_at,
      day: r.observed_on,
      form: r.form_key,
      state: r.state,
      region: units.get(r.region_id as string)?.name ?? null,
      district: units.get(r.district_id as string)?.name ?? null,
      commune: units.get(r.commune_id as string)?.name ?? null,
      site: sites.get(r.site_id as string)?.name ?? null,
    };
    fields.forEach((fld, i) => {
      rec[fld] = r[`f${i}`] ?? null;
    });
    return rec;
  });
  return {
    mode: "records",
    columns: [...["id", "observedAt", "day", "form", "state", "region", "district", "commune", "site"], ...fields].map((k) => ({ key: k, label: k })),
    rows: out,
    total: tot?.n ?? 0,
    limit: o.limit,
    offset: o.offset,
  };
}

export type { Grain };
