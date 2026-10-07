import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import {
  BASE_CATEGORY,
  DEFAULT_MIN_CELL_SIZE,
  DEFAULT_QUERY_STATES,
  FINAL_STATES,
  MISSING_CATEGORY,
  type AlertView,
  type BreakdownItem,
  type BreakdownResult,
  type ChoroplethItem,
  type DatasetState,
  type Enveloped,
  type FilterNode,
  type Grain,
  type KpiResult,
  type MapLegend,
  type PanelResult,
  type SeriesPoint,
  type SeriesResult,
  type SymbolItem,
  type UnitLevel,
  type WidgetFilters,
} from "@mdp/shared";
import { activeAlertCounts, activeAlertsForTarget } from "./alerts";
import { buildLegend, classOf, largestRemainder } from "./classify";
import { buildMeta, provisionalShare, queryFacts, valueOf, type FactQuery, type FactResult, type FactRow } from "./facts";
import { listUnits, siteIdsInUnit, sitesById, unitsById } from "./geo";
import type { IndicatorRecord } from "./indicators";
import { addDays, enumeratePeriods, resolveRange, todayInZone } from "./periods";
import { PRODUCTION_SOURCE, rows, type SourceRelations } from "./source";

/** Read services of the dashboards and the map: everything is computed from pre-aggregates (R-NF-7). */

export interface ReadContext {
  db: Executor;
  src?: SourceRelations;
  /** "Today" in the project time zone; injectable for tests. */
  today?: string;
}

export interface ResolvedFilters {
  from: string | null;
  to: string | null;
  grain: Grain;
  states: DatasetState[];
  formKey: string | null;
  fields: FilterNode | null;
  /** Single unit / site (side panel); `unitIds` / `siteIds` hold every selected id. */
  unitId: string | null;
  siteId: string | null;
  unitIds: string[];
  siteIds: string[];
  unitLevel: UnitLevel | null;
}

const src = (c: ReadContext) => c.src ?? PRODUCTION_SOURCE;

export function resolveFilters(
  f: (WidgetFilters & { grain?: Grain; validatedOnly?: boolean; from?: string; to?: string; lastDays?: number; unitIds?: string[]; siteIds?: string[] }) | undefined,
  grain: Grain,
  today: string,
): ResolvedFilters {
  const flat = f ?? {};
  const period = flat.period ?? { from: flat.from, to: flat.to, lastDays: flat.lastDays };
  const range = resolveRange(period, today);
  const states = flat.validatedOnly ? [...FINAL_STATES] : flat.states ? [...flat.states] : [...DEFAULT_QUERY_STATES];
  return {
    from: range.from,
    to: range.to,
    grain: flat.grain ?? grain,
    states,
    formKey: flat.formKey ?? null,
    fields: flat.fields ?? null,
    unitId: flat.unitId ?? (flat.unitIds?.length === 1 ? (flat.unitIds[0] as string) : null),
    siteId: flat.siteId ?? (flat.siteIds?.length === 1 ? (flat.siteIds[0] as string) : null),
    unitIds: flat.unitIds ?? (flat.unitId ? [flat.unitId] : []),
    siteIds: flat.siteIds ?? (flat.siteId ? [flat.siteId] : []),
    unitLevel: flat.unitLevel ?? null,
  };
}

/** Merges widget-level filters over the global ones: a defined local key wins (R-DB-4). */
export function mergeFilters(globalF: WidgetFilters | undefined, local: WidgetFilters | undefined): WidgetFilters {
  const out: Record<string, unknown> = { ...(globalF ?? {}) };
  for (const [k, v] of Object.entries(local ?? {})) if (v !== undefined) out[k] = v;
  return out as WidgetFilters;
}

export async function minCellSize(db: Executor, projectId: string): Promise<number> {
  const [r] = await rows<{ v: string | null }>(db, sql`SELECT settings #>> '{analytics,minCellSize}' AS v FROM projects WHERE id = ${projectId}::uuid`);
  const n = r?.v ? Number(r.v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_CELL_SIZE;
}

interface Scope {
  level: UnitLevel;
  unitId: string | null;
  siteIds: string[] | null;
}

/** Maps the unit / site filters to a stored aggregate level (R-AL-3 scopes, R-DB-3 filters). */
async function scopeOf(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters): Promise<Scope> {
  if (f.siteId) return { level: "site", unitId: null, siteIds: [f.siteId] };
  if (f.unitId) {
    const u = (await unitsById(c.db, src(c), [f.unitId])).get(f.unitId);
    if (!u) return { level: "country", unitId: null, siteIds: [] };
    return { level: u.level, unitId: u.id, siteIds: null };
  }
  void ind;
  return { level: "country", unitId: null, siteIds: null };
}

/** Stored-aggregate scopes selected by the filters: sites win over units; no selection means the national total. */
async function scopesOf(c: ReadContext, f: ResolvedFilters): Promise<Scope[]> {
  if (f.siteIds.length) return [{ level: "site", unitId: null, siteIds: f.siteIds }];
  if (f.unitIds.length) {
    const units = await unitsById(c.db, src(c), f.unitIds);
    const out: Scope[] = [];
    for (const id of f.unitIds) {
      const u = units.get(id);
      if (u) out.push({ level: u.level, unitId: u.id, siteIds: null });
    }
    return out.length ? out : [{ level: "site", unitId: null, siteIds: [] }];
  }
  return [{ level: "country", unitId: null, siteIds: null }];
}

export const isNational = (f: ResolvedFilters) => f.unitIds.length === 0 && f.siteIds.length === 0;

function mergeResults(parts: FactResult[]): FactResult {
  if (parts.length === 1) return parts[0] as FactResult;
  const map = new Map<string, FactRow>();
  const stateBreakdown: FactResult["stateBreakdown"] = {};
  let nRecords = 0;
  let nProvisional = 0;
  for (const p of parts) {
    nRecords += p.nRecords;
    nProvisional += p.nProvisional;
    for (const [k, v] of Object.entries(p.stateBreakdown)) stateBreakdown[k as DatasetState] = (stateBreakdown[k as DatasetState] ?? 0) + (v as number);
    for (const r of p.rows) {
      const k = [r.period ?? "", r.unitId ?? "", r.siteId ?? "", r.category ?? ""].join("|");
      const cur = map.get(k);
      if (!cur) map.set(k, { ...r, states: [...r.states] });
      else {
        cur.value += r.value;
        if (r.denominator !== null) cur.denominator = (cur.denominator ?? 0) + r.denominator;
        cur.nRecords += r.nRecords;
        cur.nProvisional += r.nProvisional;
        for (const s of r.states) if (!cur.states.includes(s)) cur.states.push(s);
      }
    }
  }
  return { rows: [...map.values()], stateBreakdown, nRecords, nProvisional, source: parts.some((p) => p.source === "observations") ? "observations" : "aggregates" };
}

/** Runs the same fact query on every selected scope and adds the additive components (exact for counts, sums and ratios). */
export async function queryScopes(
  c: ReadContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  extra: Partial<Omit<FactQuery, "src" | "indicator" | "grain">> = {},
): Promise<FactResult> {
  const scopes = await scopesOf(c, f);
  const parts: FactResult[] = [];
  for (const sc of scopes) {
    parts.push(await queryFacts(c.db, { ...baseQuery(c, ind, f), level: sc.level, unitId: sc.unitId, siteIds: sc.siteIds, ...extra }));
  }
  return mergeResults(parts);
}

function baseQuery(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters): Omit<FactQuery, "level" | "groupBy"> {
  return { src: src(c), indicator: ind, grain: f.grain, from: f.from, to: f.to, states: f.states, formKey: f.formKey, fields: f.fields };
}

const dec = (ind: IndicatorRecord) => ind.display?.decimals ?? 0;
export function roundTo(v: number | null, d: number): number | null {
  if (v === null) return null;
  const k = 10 ** Math.max(d, 0);
  return Math.round(v * k) / k;
}

// ------------------------------------------------------------------ series

export async function readSeries(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters): Promise<Enveloped<SeriesResult>> {
  const res = await queryScopes(c, ind, f, { groupBy: ["period"] });
  const byPeriod = new Map(res.rows.map((r) => [r.period as string, r]));
  let periods = [...byPeriod.keys()].sort();
  const lo = f.from ?? periods[0];
  const hi = f.to ?? periods[periods.length - 1];
  if (lo && hi && ind.kind !== "breakdown") {
    const filled = enumeratePeriods(lo, hi, f.grain);
    if (filled.length <= 2000) periods = filled;
  }
  const points: SeriesPoint[] = periods.map((t) => {
    const r = byPeriod.get(t);
    return {
      t,
      value: r ? roundTo(valueOf(ind, r), dec(ind) + 2) : ind.kind === "ratio" ? null : 0,
      nRecords: r?.nRecords ?? 0,
      provisionalShare: r ? provisionalShare(r.nRecords, r.nProvisional) : 0,
    };
  });
  return {
    data: { indicatorId: ind.id, code: ind.code, name: ind.name, unit: ind.unit, points },
    meta: buildMeta(ind, res, f),
  };
}

// --------------------------------------------------------------------- kpi

async function totalOf(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters, from: string | null, to: string | null) {
  const res = await queryScopes(c, ind, f, { from, to, groupBy: [] });
  const row: FactRow | undefined = res.rows[0];
  return { res, value: row ? valueOf(ind, row) : ind.kind === "ratio" ? null : 0, raw: row };
}

export async function readKpi(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters, compareDays?: number): Promise<Enveloped<KpiResult>> {
  const min = isNational(f) ? 0 : await minCellSize(c.db, ind.project_id);
  const cur = await totalOf(c, ind, f, f.from, f.to);
  let delta: KpiResult["delta"] = null;
  if (compareDays) {
    const end = f.to ?? c.today ?? todayInZone();
    const curW = await totalOf(c, ind, { ...f, grain: "day" }, addDays(end, -(compareDays - 1)), end);
    const prevW = await totalOf(c, ind, { ...f, grain: "day" }, addDays(end, -(2 * compareDays - 1)), addDays(end, -compareDays));
    const a = curW.value;
    const b = prevW.value;
    delta = { windowDays: compareDays, previous: roundTo(b, dec(ind) + 2), changePct: a !== null && b !== null && b !== 0 ? roundTo(((a - b) / Math.abs(b)) * 100, 1) : null };
  }
  const n = cur.res.nRecords;
  const suppressed = min > 0 && n > 0 && n < min;
  return {
    data: { indicatorId: ind.id, code: ind.code, value: suppressed ? null : roundTo(cur.value, dec(ind) + 2), nRecords: suppressed ? 0 : n, suppressed, delta },
    meta: buildMeta(ind, cur.res, f),
  };
}

// --------------------------------------------------------------------- map

export interface ChoroplethResult {
  level: UnitLevel;
  legend: MapLegend;
  items: ChoroplethItem[];
}

export async function readChoropleth(
  c: ReadContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  opts: { level: "region" | "district" | "commune"; countryId: string; stableLegend?: boolean },
): Promise<Enveloped<ChoroplethResult>> {
  const res = await queryFacts(c.db, { ...baseQuery(c, ind, f), level: opts.level, groupBy: ["unit"] });
  const units = await listUnits(c.db, src(c), opts.countryId, opts.level);
  const byUnit = new Map(res.rows.map((r) => [r.unitId as string, r]));

  // The scale is computed over every period so that colours do not jump while the time slider moves.
  let legendValues: number[];
  if (opts.stableLegend === false) {
    legendValues = res.rows.map((r) => valueOf(ind, r)).filter((v): v is number => v !== null);
  } else {
    const all = await queryFacts(c.db, { ...baseQuery(c, ind, f), from: null, to: null, level: opts.level, groupBy: ["unit", "period"] });
    legendValues = all.rows.map((r) => valueOf(ind, r)).filter((v): v is number => v !== null);
  }
  const legend = buildLegend(legendValues, ind.classification, ind.unit);
  const alerts = await activeAlertCounts(c.db, ind.project_id, ind.id, opts.level);

  const items: ChoroplethItem[] = units.map((u) => {
    const r = byUnit.get(u.id);
    const value = r ? roundTo(valueOf(ind, r), dec(ind) + 2) : null;
    const al = alerts.get(u.id);
    return {
      unitId: u.id,
      unitCode: u.code,
      name: u.name,
      level: u.level,
      value,
      class: classOf(value, legend.breaks),
      nRecords: r?.nRecords ?? 0,
      provisionalShare: r ? provisionalShare(r.nRecords, r.nProvisional) : 0,
      allProvisional: Boolean(r && r.nRecords > 0 && r.nProvisional === r.nRecords),
      thresholdBreached: (al?.total ?? 0) > 0,
      alertCount: al?.total ?? 0,
      criticalAlertCount: al?.critical ?? 0,
    };
  });
  return { data: { level: opts.level, legend, items }, meta: buildMeta(ind, res, f) };
}

export async function readSymbols(
  c: ReadContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  opts: { countryId: string },
): Promise<Enveloped<SymbolItem[]>> {
  let siteIds: string[] | null = null;
  if (f.siteId) siteIds = [f.siteId];
  else if (f.unitId) siteIds = await siteIdsInUnit(c.db, src(c), opts.countryId, ind.project_id, f.unitId);
  const res = await queryFacts(c.db, { ...baseQuery(c, ind, f), level: "site", siteIds, groupBy: ["site"] });
  const sites = await sitesById(c.db, src(c), res.rows.map((r) => r.siteId as string));
  const alerts = await activeAlertCounts(c.db, ind.project_id, ind.id, "site");
  const items: SymbolItem[] = res.rows
    .filter((r) => r.siteId)
    .map((r) => {
      const s = sites.get(r.siteId as string);
      const al = alerts.get(r.siteId as string);
      return {
        siteId: r.siteId as string,
        siteCode: s?.code ?? null,
        name: s?.name ?? (r.siteId as string),
        lon: s?.lon ?? null,
        lat: s?.lat ?? null,
        adminUnitId: s?.adminUnitId ?? null,
        value: roundTo(valueOf(ind, r), dec(ind) + 2),
        nRecords: r.nRecords,
        provisionalShare: provisionalShare(r.nRecords, r.nProvisional),
        alertCount: al?.total ?? 0,
        criticalAlertCount: al?.critical ?? 0,
      };
    })
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  return { data: items, meta: buildMeta(ind, res, f) };
}

export interface TimelineResult {
  grain: Grain;
  periods: string[];
  /** Value of the selected indicator per period (cumulative when `cumulative`). */
  valueByPeriod: { t: string; value: number | null; nRecords: number }[];
}

/** Periods of the time slider with the evolution of the indicator over the selection (R-MP-6). */
export async function readTimeline(c: ReadContext, ind: IndicatorRecord, f: ResolvedFilters, cumulative = false): Promise<Enveloped<TimelineResult>> {
  const series = await readSeries(c, ind, f);
  let acc = 0;
  let accN = 0;
  const valueByPeriod = series.data.points.map((p) => {
    if (!cumulative || ind.kind === "ratio") return { t: p.t, value: p.value, nRecords: p.nRecords };
    acc += p.value ?? 0;
    accN += p.nRecords;
    return { t: p.t, value: acc, nRecords: accN };
  });
  return { data: { grain: f.grain, periods: valueByPeriod.map((p) => p.t), valueByPeriod }, meta: series.meta };
}

// ------------------------------------------------------------------- panel

export async function readPanel(
  c: ReadContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  opts: { countryId: string; trendPoints?: number },
): Promise<Enveloped<PanelResult>> {
  const scope = await scopeOf(c, ind, f);
  const min = scope.level === "country" ? 0 : await minCellSize(c.db, ind.project_id);
  const total = await totalOf(c, ind, f, f.from, f.to);
  const trend = await readSeries(c, ind, f);
  const daily = await queryFacts(c.db, {
    ...baseQuery(c, ind, f),
    grain: "day",
    from: null,
    to: f.to,
    level: scope.level,
    unitId: scope.unitId,
    siteIds: scope.siteIds,
    groupBy: ["period"],
  });
  const latest = daily.rows
    .sort((a, b) => (b.period as string).localeCompare(a.period as string))
    .slice(0, 5)
    .map((r) => ({ t: r.period as string, value: roundTo(valueOf(ind, r), dec(ind) + 2), nRecords: r.nRecords }));

  let name = "National";
  let code: string | null = null;
  let parentName: string | null = null;
  let id: string | null = null;
  if (f.siteId) {
    const s = (await sitesById(c.db, src(c), [f.siteId])).get(f.siteId);
    name = s?.name ?? f.siteId;
    code = s?.code ?? null;
    id = f.siteId;
    if (s?.adminUnitId) parentName = (await unitsById(c.db, src(c), [s.adminUnitId])).get(s.adminUnitId)?.name ?? null;
  } else if (f.unitId) {
    const u = (await unitsById(c.db, src(c), [f.unitId])).get(f.unitId);
    name = u?.name ?? f.unitId;
    code = u?.code ?? null;
    parentName = u?.parentName ?? null;
    id = f.unitId;
  }

  let bySite: PanelResult["bySite"] = [];
  if (f.unitId && !f.siteId) {
    const siteIds = await siteIdsInUnit(c.db, src(c), opts.countryId, ind.project_id, f.unitId);
    if (siteIds.length) {
      const sr = await queryFacts(c.db, { ...baseQuery(c, ind, f), level: "site", siteIds, groupBy: ["site"] });
      const names = await sitesById(c.db, src(c), siteIds);
      bySite = sr.rows.map((r) => ({
        siteId: r.siteId as string,
        name: names.get(r.siteId as string)?.name ?? (r.siteId as string),
        value: min > 0 && r.nRecords > 0 && r.nRecords < min ? null : roundTo(valueOf(ind, r), dec(ind) + 2),
      }));
    }
  }

  const suppressed = min > 0 && total.res.nRecords > 0 && total.res.nRecords < min;
  const openAlerts: AlertView[] = await activeAlertsForTarget(c.db, ind.project_id, ind.id, { unitId: f.unitId, siteId: f.siteId }, src(c));
  const limit = opts.trendPoints ?? 60;
  return {
    data: {
      scope: { level: scope.level, id, name, code, parentName },
      indicator: { id: ind.id, code: ind.code, name: ind.name, unit: ind.unit },
      value: suppressed ? null : roundTo(total.value, dec(ind) + 2),
      suppressed,
      trend: suppressed ? [] : trend.data.points.slice(-limit),
      latest: suppressed ? [] : latest,
      nRecords: total.res.nRecords,
      stateBreakdown: total.res.stateBreakdown,
      lastUpdate: ind.computed_at ? ind.computed_at.toISOString() : null,
      openAlerts,
      bySite,
    },
    meta: buildMeta(ind, total.res, f),
  };
}

// --------------------------------------------------------------- breakdown

export async function readBreakdown(
  c: ReadContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  labels?: Record<string, string>,
): Promise<Enveloped<BreakdownResult>> {
  if (ind.kind !== "breakdown") throw new Error("Indicator is not a breakdown");
  const min = isNational(f) ? 0 : await minCellSize(c.db, ind.project_id);
  const res = await queryScopes(c, ind, f, { groupBy: ["category"], includeReserved: true });
  const base = res.rows.find((r) => r.category === BASE_CATEGORY)?.value ?? 0;
  const missing = res.rows.find((r) => r.category === MISSING_CATEGORY)?.value ?? 0;
  const cats = res.rows.filter((r) => r.category !== BASE_CATEGORY && r.category !== MISSING_CATEGORY).sort((a, b) => b.value - a.value);
  const multiple = ind.definition.kind === "breakdown" && Boolean(ind.definition.multiple);
  const suppressed = min > 0 && base > 0 && base < min;
  const pct = multiple ? cats.map((r) => (base ? Math.round((r.value / base) * 100) : 0)) : largestRemainder(cats.map((r) => r.value), base);
  const items: BreakdownItem[] = cats.map((r, i) => ({
    key: r.category as string,
    label: labels?.[r.category as string] ?? (r.category as string),
    count: suppressed ? null : r.value,
    share: suppressed || !base ? null : r.value / base,
    sharePct: suppressed || !base ? null : (pct[i] as number),
  }));
  return {
    data: { base: suppressed ? null : base, missing: suppressed ? null : missing, multiple, suppressed, lowSample: !suppressed && base < 30 && base > 0, items: suppressed ? [] : items },
    meta: buildMeta(ind, res, f),
  };
}
