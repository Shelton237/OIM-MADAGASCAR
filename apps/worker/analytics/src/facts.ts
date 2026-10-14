import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import {
  BASE_CATEGORY,
  DEFAULT_QUERY_STATES,
  FINAL_STATES,
  MISSING_CATEGORY,
  type AnalyticsMeta,
  type DatasetState,
  type FilterNode,
  type Grain,
  type UnitLevel,
} from "@mdp/shared";
import type { IndicatorRecord } from "./indicators";
import { buildFactSelect, finalValue } from "./metrics";
import { rows, sqlList, textArray, uuidArray, type SourceRelations } from "./source";

/**
 * Read path shared by every screen: sums stored additive components with a configurable grouping.
 * Reads the pre-aggregates (R-NF-7). Only when a request filters on arbitrary form fields (R-DB-3), which no
 * aggregate can answer, the same indicator definition is evaluated on the observations of the requested window
 * and the result is cached in memory until the aggregates of the project change.
 */

export type GroupDim = "period" | "unit" | "site" | "category";

export interface FactQuery {
  src: SourceRelations;
  indicator: IndicatorRecord;
  grain: Grain;
  from?: string | null;
  to?: string | null;
  level: UnitLevel;
  unitId?: string | null;
  siteIds?: readonly string[] | null;
  states?: readonly DatasetState[];
  groupBy?: readonly GroupDim[];
  /** Only these categories (breakdown indicators). */
  categories?: readonly string[];
  /** With groupBy category: keep '__base__' and '__missing__' rows too. */
  includeReserved?: boolean;
  formKey?: string | null;
  fields?: FilterNode | null;
}

export interface FactRow {
  period: string | null;
  unitId: string | null;
  siteId: string | null;
  category: string | null;
  value: number;
  denominator: number | null;
  nRecords: number;
  nProvisional: number;
  /** Data states present in the row. */
  states: DatasetState[];
}

export interface FactResult {
  rows: FactRow[];
  /** Records per state, counted once per record (never per category). */
  stateBreakdown: Partial<Record<DatasetState, number>>;
  nRecords: number;
  nProvisional: number;
  source: "aggregates" | "observations";
}

interface RawRow {
  period?: string;
  unit_id?: string | null;
  site_id?: string | null;
  category?: string;
  state: DatasetState;
  value: number | null;
  denominator: number | null;
  n: number;
  nb: number;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 300;
const cache = new Map<string, { at: number; result: FactResult }>();
/**
 * Single flight: identical field-filtered computations that arrive while one is running share its promise instead of
 * each scanning the observations (several users opening the same filtered view at once). Failures are not cached.
 */
const inflight = new Map<string, Promise<FactResult>>();

export function clearFactCache(): void {
  cache.clear();
}

/** Number of distinct field-filtered computations currently running (tests, diagnostics). */
export function inflightFactQueries(): number {
  return inflight.size;
}

function isAdHoc(q: FactQuery): boolean {
  return Boolean(q.fields) || Boolean(q.formKey && q.formKey !== q.indicator.form_key);
}

export async function queryFacts(db: Executor, q: FactQuery): Promise<FactResult> {
  const adHoc = isAdHoc(q);
  let key = "";
  if (adHoc) {
    key = createHash("sha256")
      .update(JSON.stringify({ ...q, src: q.src, indicator: [q.indicator.id, q.indicator.version, q.indicator.computed_at?.toISOString() ?? null] }))
      .digest("hex");
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;
    const running = inflight.get(key);
    if (running) return running;
    const pending = run(db, q, adHoc)
      .then((result) => {
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
        cache.set(key, { at: Date.now(), result });
        return result;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  }
  return run(db, q, adHoc);
}

/** The SQL of a fact query (exported so that execution plans can be inspected, docs/api/analytics-performance.md). */
export function buildFactsSql(q: FactQuery, adHoc: boolean = isAdHoc(q)): SQL {
  const ind = q.indicator;
  const states = q.states ?? DEFAULT_QUERY_STATES;
  const groupBy = new Set(q.groupBy ?? []);
  const isBreakdown = ind.kind === "breakdown";
  const source: SQL = adHoc
    ? sql`(${buildFactSelect({
        src: q.src,
        indicator: { id: ind.id, projectId: ind.project_id, formKey: ind.form_key, definition: ind.definition },
        grain: q.grain,
        range: { from: q.from, to: q.to },
        states,
        formKey: q.formKey,
        fields: q.fields,
      })})`
    : sql`indicator_aggregates`;

  const where: SQL[] = [
    sql`f.indicator_id = ${ind.id}::uuid`,
    sql`f.grain = ${q.grain}::text`,
    sql`f.unit_level = ${q.level}::text`,
    sql`f.state = ANY(${textArray(states)})`,
  ];
  if (!adHoc) where.push(sql`f.project_id = ${ind.project_id}::uuid`);
  if (q.from) where.push(sql`f.period_start >= ${q.from}::date`);
  if (q.to) where.push(sql`f.period_start <= ${q.to}::date`);
  if (q.unitId) where.push(sql`f.unit_id = ${q.unitId}::uuid`);
  if (q.siteIds) where.push(q.siteIds.length ? sql`f.site_id = ANY(${uuidArray(q.siteIds)})` : sql`false`);

  if (isBreakdown) {
    if (q.categories) where.push(sql`f.category = ANY(${textArray(q.categories)})`);
    else if (groupBy.has("category")) {
      if (!q.includeReserved) where.push(sql`f.category NOT IN (${BASE_CATEGORY}, ${MISSING_CATEGORY})`);
    } else where.push(sql`f.category = ${BASE_CATEGORY}`);
  }

  const dims: SQL[] = [];
  const outs: SQL[] = [];
  if (groupBy.has("period")) {
    dims.push(sql`f.period_start`);
    outs.push(sql`f.period_start::text AS period`);
  }
  if (groupBy.has("unit")) {
    dims.push(sql`f.unit_id`);
    outs.push(sql`f.unit_id AS unit_id`);
  }
  if (groupBy.has("site")) {
    dims.push(sql`f.site_id`);
    outs.push(sql`f.site_id AS site_id`);
  }
  if (groupBy.has("category")) {
    dims.push(sql`f.category`);
    outs.push(sql`f.category AS category`);
  }
  dims.push(sql`f.state`);

  // `nb` counts each record once: scalar rows, or the '__base__' row of a breakdown.
  const baseOnly = isBreakdown ? sql`f.category = ${BASE_CATEGORY}` : sql`true`;
  return sql`SELECT ${outs.length ? sql`${sqlList(outs)},` : sql``} f.state,
          SUM(f.value)::float8 AS value, SUM(f.denominator)::float8 AS denominator,
          SUM(f.n_records)::int AS n, COALESCE(SUM(f.n_records) FILTER (WHERE ${baseOnly}), 0)::int AS nb
        FROM ${source} f WHERE ${sql.join(where, sql` AND `)} GROUP BY ${sqlList(dims)}`;
}

async function run(db: Executor, q: FactQuery, adHoc: boolean): Promise<FactResult> {
  const groupBy = new Set(q.groupBy ?? []);
  const isBreakdown = q.indicator.kind === "breakdown";
  const raw = await rows<RawRow>(db, buildFactsSql(q, adHoc));

  const merged = new Map<string, FactRow>();
  const stateBreakdown: Partial<Record<DatasetState, number>> = {};
  let nRecords = 0;
  let nProvisional = 0;
  for (const r of raw) {
    const k = [r.period ?? "", r.unit_id ?? "", r.site_id ?? "", r.category ?? ""].join("|");
    const isFinal = FINAL_STATES.includes(r.state);
    let row = merged.get(k);
    if (!row) {
      row = { period: r.period ?? null, unitId: r.unit_id ?? null, siteId: r.site_id ?? null, category: r.category ?? null, value: 0, denominator: null, nRecords: 0, nProvisional: 0, states: [] };
      merged.set(k, row);
    }
    row.value += Number(r.value ?? 0);
    if (r.denominator !== null && r.denominator !== undefined) row.denominator = (row.denominator ?? 0) + Number(r.denominator);
    row.nRecords += isBreakdown && groupBy.has("category") && r.category !== BASE_CATEGORY ? Number(r.n) : Number(r.n);
    if (!isFinal) row.nProvisional += Number(r.n);
    if (!row.states.includes(r.state)) row.states.push(r.state);
    stateBreakdown[r.state] = (stateBreakdown[r.state] ?? 0) + Number(r.nb);
    nRecords += Number(r.nb);
    if (!isFinal) nProvisional += Number(r.nb);
  }
  return { rows: [...merged.values()], stateBreakdown, nRecords, nProvisional, source: adHoc ? "observations" : "aggregates" };
}

export function valueOf(ind: IndicatorRecord, row: Pick<FactRow, "value" | "denominator">): number | null {
  return finalValue(ind.definition, row.value, row.denominator);
}

export function provisionalShare(n: number, np: number): number {
  return n > 0 ? np / n : 0;
}

export function buildMeta(
  ind: IndicatorRecord | null,
  res: Pick<FactResult, "stateBreakdown" | "nRecords" | "nProvisional" | "source">,
  extra: { from?: string | null; to?: string | null; grain: Grain; states?: readonly DatasetState[] },
): AnalyticsMeta {
  return {
    asOf: ind?.computed_at ? ind.computed_at.toISOString() : null,
    provisionalShare: provisionalShare(res.nRecords, res.nProvisional),
    stateBreakdown: res.stateBreakdown,
    nRecords: res.nRecords,
    source: res.source,
    indicator: ind
      ? {
          id: ind.id,
          code: ind.code,
          name: ind.name,
          unit: ind.unit,
          kind: ind.kind,
          decimals: ind.display?.decimals ?? 0,
          direction: ind.display?.direction ?? "neutral",
        }
      : null,
    period: { from: extra.from ?? null, to: extra.to ?? null, grain: extra.grain },
    states: [...(extra.states ?? DEFAULT_QUERY_STATES)],
  };
}
