import { sql } from "drizzle-orm";
import { z } from "zod";
import { requireProject, ServiceError, type Executor, type SessionUser } from "@mdp/db";
import {
  datasetStateSchema,
  filterNodeSchema,
  type AlertView,
  type BreakdownResult,
  type FilterNode,
  type Grain,
  type IndicatorView,
  type LocalizedText,
} from "@mdp/shared";
import { activeAlertDays } from "./alerts";
import { largestRemainder } from "./classify";
import { buildMeta, provisionalShare, queryFacts, valueOf, type FactResult, type FactRow } from "./facts";
import { sitesById, siteIdsInUnit, unitsAtLevel, unitsById, listSites } from "./geo";
import { findIndicator, type IndicatorRecord } from "./indicators";
import { addDays, diffDays, periodEnd, periodStart, todayInZone } from "./periods";
import {
  isNational,
  minCellSize,
  queryScopes,
  readBreakdown,
  readChoropleth,
  readPanel,
  readSeries,
  readSymbols,
  resolveFilters,
  roundTo,
  type ReadContext,
  type ResolvedFilters,
} from "./read";
import { NIL_UUID, PRODUCTION_SOURCE, rel, rows, type SourceRelations } from "./source";

/**
 * Adapters between the engine and the wire contract used by the front-ends (docs/api/analytics.md): query-string
 * parsing, label resolution by locale, and the response shapes of /query, /map/* , /sites/* and /survey/*.
 */

export type Locale = "fr" | "en";

export interface ContractContext extends ReadContext {
  countryId: string;
  user: SessionUser;
  locale: Locale;
  src?: SourceRelations;
}

const src = (c: ContractContext) => c.src ?? PRODUCTION_SOURCE;

export function pick(t: LocalizedText | Record<string, string> | null | undefined, locale: Locale): string | null {
  if (!t) return null;
  const r = t as Record<string, string | undefined>;
  return r[locale] ?? r.fr ?? Object.values(r)[0] ?? null;
}

// --------------------------------------------------------------- query string

const csv = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

export const contractQuerySchema = z.object({
  projectId: z.uuid().optional(),
  indicatorId: z.string().min(1).max(100).optional(),
  indicator: z.string().min(1).max(100).optional(),
  groupBy: z.enum(["none", "time", "site", "adminUnit", "field"]).optional(),
  groupField: z.string().max(200).optional(),
  step: z.enum(["day", "week", "month"]).optional(),
  from: day.optional(),
  to: day.optional(),
  day: day.optional(),
  lastDays: z.coerce.number().int().min(1).max(3660).optional(),
  /** Key figures: change of the last N days against the N days before, instead of the preceding window of the same length. */
  compareDays: z.coerce.number().int().min(1).max(366).optional(),
  adminUnitIds: csv.optional(),
  siteIds: csv.optional(),
  siteId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  formId: z.string().max(200).optional(),
  fields: z.string().max(20_000).optional(),
  validatedOnly: bool.optional(),
  states: csv.pipe(z.array(datasetStateSchema)).optional(),
  level: z.enum(["region", "district", "commune"]).optional(),
  locale: z.enum(["fr", "en"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  individual: bool.optional(),
  format: z.enum(["csv", "xlsx"]).optional(),
  content: z.enum(["widget", "aggregate", "records"]).optional(),
  indicators: csv.optional(),
  /** Map flows: towards the monitoring points (`in`, entries) or away from them (`out`, exits). */
  direction: z.enum(["in", "out"]).optional(),
  /** Map flows: one transport mode (a category of the project's transport indicator), when the flow records carry it. */
  transport: z.string().min(1).max(120).optional(),
});
export type ContractQuery = z.infer<typeof contractQuerySchema>;

interface FeFieldFilter {
  field: string;
  op: "eq" | "neq" | "in";
  values: string[];
}

/** Accepts the dashboard format `[{ field, op, values }]` or a filter tree. */
export function parseFieldsParam(raw: string | undefined): FilterNode | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ServiceError("validation_failed", "fields must be JSON");
  }
  if (Array.isArray(json)) {
    const list = z
      .array(z.object({ field: z.string().max(200), op: z.enum(["eq", "neq", "in"]), values: z.array(z.string().max(300)).min(1).max(100) }))
      .max(20)
      .parse(json) as FeFieldFilter[];
    if (!list.length) return null;
    const nodes = list.map((f): unknown =>
      f.op === "in" ? { op: "in", field: f.field, values: f.values } : f.op === "neq" ? (f.values.length > 1 ? { op: "nin", field: f.field, values: f.values } : { op: "neq", field: f.field, value: f.values[0] }) : f.values.length > 1 ? { op: "in", field: f.field, values: f.values } : { op: "eq", field: f.field, value: f.values[0] },
    );
    return filterNodeSchema.parse(nodes.length === 1 ? nodes[0] : { op: "and", conditions: nodes });
  }
  return filterNodeSchema.parse(json);
}

export function filtersOf(q: ContractQuery, today: string = todayInZone()): ResolvedFilters {
  const f = resolveFilters(
    {
      from: q.from,
      to: q.to,
      lastDays: q.lastDays,
      grain: q.step,
      validatedOnly: q.validatedOnly,
      states: q.states,
      formKey: q.formId,
      fields: parseFieldsParam(q.fields) ?? undefined,
      unitIds: q.adminUnitIds ?? (q.unitId ? [q.unitId] : undefined),
      siteIds: q.siteIds ?? (q.siteId ? [q.siteId] : undefined),
    } as never,
    q.step ?? "day",
    today,
  );
  return f;
}

// ----------------------------------------------------------------- indicators

export type ContractKind = "count" | "rate";

export function contractIndicator(v: IndicatorView, locale: Locale) {
  const name = pick(v.name, locale) ?? v.code;
  const kind: ContractKind = v.definition.kind === "ratio" ? "rate" : "count";
  const dimensions = v.definition.kind === "breakdown" ? ["none", "field", "time"] : ["none", "time", "site", "adminUnit"];
  return {
    id: v.id,
    projectId: v.projectId,
    code: v.code,
    name,
    label: name,
    unit: pick(v.unit, locale),
    kind,
    dimensions,
    nameI18n: v.name,
    unitI18n: v.unit,
    description: v.description,
    formKey: v.formKey,
    definitionKind: v.kind,
    definition: v.definition,
    classification: v.classification,
    display: v.display,
    drilldownFields: v.drilldownFields,
    status: v.status,
    version: v.version,
    rebuildPending: v.rebuildPending,
    computedAt: v.computedAt,
  };
}

export const kindOf = (ind: IndicatorRecord): ContractKind => (ind.definition.kind === "ratio" ? "rate" : "count");
export const labelOf = (ind: IndicatorRecord, locale: Locale) => pick(ind.name, locale) ?? ind.code;
export const unitOf = (ind: IndicatorRecord, locale: Locale) => pick(ind.unit, locale);

// ------------------------------------------------------------------- /query

interface SeriesOut {
  key: string;
  label: string;
  points: { x: string; label?: string; y: number | null; suppressed?: boolean }[];
}

export interface QueryResult {
  asOf: string | null;
  provisionalShare: number;
  stateBreakdown: Record<string, number | undefined>;
  source: "aggregates" | "observations";
  unit: string | null;
  recordCount: number;
  base?: number;
  minCount: number;
  suppressed?: boolean;
  value?: number | null;
  previousValue?: number | null;
  deltaPct?: number | null;
  series?: SeriesOut[];
  columns?: { key: string; label: string; numeric?: boolean }[];
  rows?: Record<string, string | number | null>[];
}

const dec = (ind: IndicatorRecord) => (ind.display?.decimals ?? 0) + 2;

/** Sites of the selected units (any depth) when only units are filtered, for the by-site breakdown. */
async function withSitesOfUnits(c: ContractContext, ind: IndicatorRecord, f: ResolvedFilters): Promise<ResolvedFilters> {
  if (f.siteIds.length || !f.unitIds.length) return f;
  const ids = new Set<string>();
  for (const u of f.unitIds) for (const s of await siteIdsInUnit(c.db, src(c), c.countryId, ind.project_id, u)) ids.add(s);
  return { ...f, siteIds: ids.size ? [...ids] : [NIL_UUID], siteId: null, unitIds: [], unitId: null };
}

export async function runQuery(
  c: ContractContext,
  ind: IndicatorRecord,
  f: ResolvedFilters,
  groupBy: NonNullable<ContractQuery["groupBy"]> | undefined,
  level: "region" | "district" | "commune" = "district",
  compareDays?: number,
): Promise<QueryResult> {
  const cfgMin = await minCellSize(c.db, ind.project_id);
  const min = isNational(f) ? 0 : cfgMin;
  const decimals = dec(ind);
  const mode = groupBy ?? "none";
  const head = (res: Parameters<typeof buildMeta>[1]) => {
    const m = buildMeta(ind, res, f);
    return { asOf: m.asOf, provisionalShare: m.provisionalShare, stateBreakdown: m.stateBreakdown as Record<string, number | undefined>, source: m.source, unit: unitOf(ind, c.locale), recordCount: res.nRecords, minCount: cfgMin };
  };

  if (ind.kind === "breakdown" && (mode === "none" || mode === "field")) {
    const b = await readBreakdown(c, ind, f, choiceLabels(ind, c.locale));
    return {
      asOf: b.meta.asOf,
      provisionalShare: b.meta.provisionalShare,
      stateBreakdown: b.meta.stateBreakdown as Record<string, number | undefined>,
      source: b.meta.source,
      unit: unitOf(ind, c.locale),
      recordCount: b.meta.nRecords,
      base: b.data.base ?? 0,
      minCount: cfgMin,
      suppressed: b.data.suppressed,
      series: [{ key: ind.code, label: labelOf(ind, c.locale), points: b.data.items.map((i) => ({ x: i.key, label: i.label, y: i.count, suppressed: b.data.suppressed || undefined })) }],
      columns: [{ key: "label", label: "label" }, { key: "value", label: "value", numeric: true }, { key: "share", label: "share", numeric: true }],
      rows: b.data.items.map((i) => ({ key: i.key, label: i.label, value: i.count, share: i.sharePct })),
    };
  }

  if (mode === "time") {
    if (ind.kind === "breakdown") {
      const res = await queryScopes(c, ind, f, { groupBy: ["period", "category"] });
      const cats = [...new Set(res.rows.map((r) => r.category as string))].sort();
      const periods = [...new Set(res.rows.map((r) => r.period as string))].sort();
      const labels = choiceLabels(ind, c.locale);
      const series = cats.map((k) => ({ key: k, label: labels[k] ?? k, points: periods.map((t) => ({ x: t, y: res.rows.find((r) => r.period === t && r.category === k)?.value ?? 0 })) }));
      return { ...head(res), series, columns: [{ key: "label", label: "label" }], rows: [] };
    }
    const s = await readSeries(c, ind, f);
    const hide = min > 0 && s.meta.nRecords > 0 && s.meta.nRecords < min;
    const points = s.data.points.map((p) => ({ x: p.t, y: hide ? null : p.value, ...(hide ? { suppressed: true } : {}) }));
    return {
      asOf: s.meta.asOf,
      provisionalShare: s.meta.provisionalShare,
      stateBreakdown: s.meta.stateBreakdown as Record<string, number | undefined>,
      source: s.meta.source,
      unit: unitOf(ind, c.locale),
      recordCount: s.meta.nRecords,
      minCount: cfgMin,
      suppressed: hide || undefined,
      series: [{ key: ind.code, label: labelOf(ind, c.locale), points }],
      columns: [{ key: "label", label: "period" }, { key: "value", label: "value", numeric: true }],
      rows: s.data.points.map((p) => ({ label: p.t, value: hide ? null : p.value })),
    };
  }

  if (mode === "site" || mode === "adminUnit") {
    const fs = mode === "site" ? await withSitesOfUnits(c, ind, f) : f;
    const bySite = mode === "site";
    const res = bySite
      ? await queryScopes(c, ind, fs, { groupBy: ["site"], level: "site" })
      : await queryScopes(c, ind, { ...fs, unitIds: [], unitId: null, siteIds: [], siteId: null }, { groupBy: ["unit"], level });
    let list = res.rows;
    const ids = list.map((r) => (bySite ? r.siteId : r.unitId)).filter((x): x is string => Boolean(x));
    const names: Map<string, { name: string }> = bySite ? await sitesById(c.db, src(c), ids) : await unitsById(c.db, src(c), ids);
    if (!bySite && f.unitIds.length) {
      const allowed = await unitsById(c.db, src(c), ids);
      list = list.filter((r) => f.unitIds.includes(r.unitId as string) || f.unitIds.includes(allowed.get(r.unitId as string)?.parentId as string));
    }
    const items = list
      .map((r: FactRow) => {
        const id = (bySite ? r.siteId : r.unitId) as string;
        const small = cfgMin > 0 && r.nRecords > 0 && r.nRecords < cfgMin;
        return { id, label: names.get(id)?.name ?? id, value: small ? null : roundTo(valueOf(ind, r), decimals), suppressed: small, nRecords: small ? null : r.nRecords };
      })
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    return {
      ...head(res),
      series: [{ key: ind.code, label: labelOf(ind, c.locale), points: items.map((i) => ({ x: i.id, label: i.label, y: i.value, ...(i.suppressed ? { suppressed: true } : {}) })) }],
      columns: [{ key: "label", label: "label" }, { key: "value", label: "value", numeric: true }, { key: "nRecords", label: "records", numeric: true }],
      rows: items.map((i) => ({ key: i.id, label: i.label, value: i.value, nRecords: i.nRecords })),
    };
  }

  // groupBy none: one value with the change against the preceding window of the same length.
  if (mode === "field") throw new ServiceError("validation_failed", "groupBy=field needs a breakdown indicator");
  const cur = await queryScopes(c, ind, f, { groupBy: [] });
  const row = cur.rows[0];
  const small = min > 0 && cur.nRecords > 0 && cur.nRecords < min;
  let previous: number | null = null;
  let deltaPct: number | null = null;
  if (compareDays) {
    // Rolling comparison: the last N days of the period against the N days before them.
    const end = f.to ?? c.today ?? todayInZone();
    const day = { ...f, grain: "day" as const };
    const windowValue = async (from: string, to: string): Promise<number | null> => {
      const r = (await queryScopes(c, ind, day, { from, to, groupBy: [] })).rows[0];
      return r ? valueOf(ind, r) : ind.kind === "ratio" ? null : 0;
    };
    const current = await windowValue(addDays(end, -(compareDays - 1)), end);
    previous = await windowValue(addDays(end, -(2 * compareDays - 1)), addDays(end, -compareDays));
    deltaPct = current !== null && previous !== null && previous !== 0 ? roundTo(((current - previous) / Math.abs(previous)) * 100, 1) : null;
  } else if (f.from && f.to) {
    const len = diffDays(f.to, f.from) + 1;
    const prev = await queryScopes(c, ind, { ...f, from: addDays(f.from, -len), to: addDays(f.from, -1) }, { from: addDays(f.from, -len), to: addDays(f.from, -1), groupBy: [] });
    const pr = prev.rows[0];
    previous = pr ? valueOf(ind, pr) : ind.kind === "ratio" ? null : 0;
    const v = row ? valueOf(ind, row) : ind.kind === "ratio" ? null : 0;
    deltaPct = v !== null && previous !== null && previous !== 0 ? roundTo(((v - previous) / Math.abs(previous)) * 100, 1) : null;
  }
  const value = small ? null : roundTo(row ? valueOf(ind, row) : ind.kind === "ratio" ? null : 0, decimals);
  return {
    ...head(cur),
    suppressed: small || undefined,
    value,
    previousValue: small ? null : roundTo(previous, decimals),
    deltaPct: small ? null : deltaPct,
    columns: [{ key: "label", label: "label" }, { key: "value", label: "value", numeric: true }],
    rows: [{ label: labelOf(ind, c.locale), value }],
  };
}

export function choiceLabels(ind: IndicatorRecord, locale: Locale): Record<string, string> {
  const raw = (ind.display as { choiceLabels?: Record<string, LocalizedText | string> }).choiceLabels ?? {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = typeof v === "string" ? v : (pick(v, locale) ?? k);
  return out;
}

// ---------------------------------------------------------------------- map

export function periodOf(dayStr: string, step: Grain): { from: string; to: string } {
  const start = periodStart(dayStr, step);
  return { from: start, to: periodEnd(start, step) };
}

/**
 * Thematic layers. `flowCodes` (the entries / exits indicators of `settings.analytics.sitePages`) marks the indicator that
 * counts the flows towards the monitoring points (`flow: "in"`) and away from them (`flow: "out"`), so that the map knows
 * which indicator to show for origins and destinations without any indicator code in the interface.
 */
export async function mapLayers(indicators: IndicatorView[], locale: Locale, flowCodes?: { in?: string; out?: string } | null) {
  const layers = new Map<string, { id: string; label: string; indicators: unknown[] }>();
  for (const v of indicators) {
    if (!v.display.mapLayer || v.definition.kind === "breakdown") continue;
    const theme = v.display.theme ?? "default";
    const layer = layers.get(theme) ?? { id: theme, label: theme === "default" ? "" : theme, indicators: [] };
    const flow = flowCodes?.in && v.code === flowCodes.in ? "in" : flowCodes?.out && v.code === flowCodes.out ? "out" : undefined;
    layer.indicators.push({
      ...(flow ? { flow } : {}),
      id: v.id,
      label: pick(v.name, locale) ?? v.code,
      unit: pick(v.unit, locale) ?? "",
      kind: v.definition.kind === "ratio" ? "rate" : "count",
      classification: { method: v.classification.method, classes: v.classification.classes, ...(v.classification.breaks ? { breaks: v.classification.breaks } : {}) },
      levels: ["region", "district", "commune"],
    });
    layers.set(theme, layer);
  }
  return [...layers.values()];
}

export async function mapTimeline(c: ContractContext, ind: IndicatorRecord, f: ResolvedFilters) {
  const [range] = await rows<{ lo: string | null; hi: string | null }>(
    c.db,
    sql`SELECT min(period_start)::text AS lo, max(period_start)::text AS hi FROM indicator_aggregates WHERE indicator_id = ${ind.id}::uuid AND grain = 'day' AND unit_level = 'country'`,
  );
  const today = c.today ?? todayInZone();
  const s = await readSeries(c, ind, { ...f, grain: "day", from: range?.lo ?? null, to: range?.hi ?? null });
  return {
    start: range?.lo ?? today,
    end: range?.hi ?? today,
    steps: ["day", "week", "month"],
    valueByPeriod: s.data.points.map((p) => ({ date: p.t, value: p.value ?? 0 })),
    /** Active alerts of the indicator by the last day of their window (markers of the time slider). */
    alerts: await activeAlertDays(c.db, ind.project_id, ind.id),
    asOf: s.meta.asOf,
  };
}

const severityOf = (total: number, critical: number): "warning" | "critical" | undefined => (critical > 0 ? "critical" : total > 0 ? "warning" : undefined);

export async function mapChoropleth(c: ContractContext, ind: IndicatorRecord, f: ResolvedFilters, dayStr: string, step: Grain, level: "region" | "district" | "commune") {
  const p = periodOf(dayStr, step);
  const r = await readChoropleth(c, ind, { ...f, grain: step, from: p.from, to: p.to }, { level, countryId: c.countryId });
  // Value of the preceding period of the same step (day before, week before, month before) for the variation of the hover card.
  const prev = periodOf(addDays(p.from, -1), step);
  const before = await queryFacts(c.db, {
    src: src(c),
    indicator: ind,
    grain: step,
    from: prev.from,
    to: prev.to,
    level,
    states: f.states,
    formKey: f.formKey,
    fields: f.fields,
    groupBy: ["unit"],
  });
  const previousByUnit = new Map(before.rows.map((x) => [x.unitId as string, roundTo(valueOf(ind, x), dec(ind))]));
  const noPrevious = ind.kind === "ratio" ? null : 0;
  return {
    indicatorId: ind.id,
    unit: unitOf(ind, c.locale) ?? "",
    level,
    day: p.from,
    items: r.data.items.map((i) => ({
      unitCode: i.unitCode ?? i.unitId,
      unitId: i.unitId,
      name: i.name,
      value: i.value,
      previousValue: previousByUnit.has(i.unitId) ? (previousByUnit.get(i.unitId) as number | null) : noPrevious,
      previousDay: prev.from,
      thresholdBreached: i.thresholdBreached,
      alertCount: i.alertCount,
      ...(severityOf(i.alertCount, i.criticalAlertCount) ? { alertSeverity: severityOf(i.alertCount, i.criticalAlertCount) } : {}),
      state: i.nRecords > 0 && i.provisionalShare === 0 ? "validated" : "provisional",
      provisionalShare: i.provisionalShare,
    })),
    classification: { method: r.data.legend.method, classes: r.data.legend.classes, breaks: r.data.legend.breaks },
    legend: { min: r.data.legend.min, max: r.data.legend.max, breaks: r.data.legend.breaks, unit: unitOf(ind, c.locale) },
    asOf: r.meta.asOf,
    provisionalShare: r.meta.provisionalShare,
    stateBreakdown: r.meta.stateBreakdown,
  };
}

export async function mapSymbols(c: ContractContext, ind: IndicatorRecord, f: ResolvedFilters, dayStr: string, step: Grain) {
  const p = periodOf(dayStr, step);
  const r = await readSymbols(c, ind, { ...f, grain: step, from: p.from, to: p.to }, { countryId: c.countryId });
  const units = await unitsById(c.db, src(c), r.data.map((s) => s.adminUnitId).filter((x): x is string => Boolean(x)));
  const info = await sitesById(c.db, src(c), r.data.map((s) => s.siteId));
  const pages = await sitePagesConfig(c.db, ind.project_id);
  return {
    indicatorId: ind.id,
    unit: unitOf(ind, c.locale) ?? "",
    day: p.from,
    items: r.data
      .filter((s) => s.lon !== null && s.lat !== null && s.value !== null)
      .map((s) => ({
        siteId: s.siteId,
        siteCode: s.siteCode,
        name: s.name,
        symbol: siteSymbol(s.siteCode ? pages?.sites?.[s.siteCode]?.symbol : undefined, info.get(s.siteId)?.type ?? null),
        unitCode: (s.adminUnitId ? (units.get(s.adminUnitId)?.code ?? s.adminUnitId) : "") as string,
        lon: s.lon as number,
        lat: s.lat as number,
        value: s.value as number,
        provisionalShare: s.provisionalShare,
        alertCount: s.alertCount,
        ...(severityOf(s.alertCount, s.criticalAlertCount) ? { alertSeverity: severityOf(s.alertCount, s.criticalAlertCount) } : {}),
      })),
    asOf: r.meta.asOf,
  };
}

/** Map settings of a project (`settings.analytics.map`): units standing for other countries and where their arcs start. */
export interface MapSettings {
  abroadUnits?: { code: string; label?: LocalizedText; anchor?: [number, number] }[];
  /**
   * `none`: no origin-destination flow is drawn. For a project whose records are located at the monitoring point and
   * give the origin as an answer: the place of a record is then not the other end of the flow.
   */
  flows?: "none";
}

export async function mapSettings(db: Executor, projectId: string): Promise<MapSettings | null> {
  const [r] = await rows<{ cfg: MapSettings | null }>(db, sql`SELECT settings #> '{analytics,map}' AS cfg FROM projects WHERE id = ${projectId}::uuid`);
  return r?.cfg ?? null;
}

export type FlowDirection = "in" | "out";

export interface FlowItem {
  /** Unit of origin (entries); null for exits, whose origin is the monitoring point. */
  originCode: string | null;
  /** Unit of destination (exits); null for entries, whose destination is the monitoring point. */
  destCode: string | null;
  /** Monitoring point at the other end of the flow. */
  siteId: string;
  name: string;
  value: number | null;
  previousValue: number | null;
  suppressed: boolean;
}

/**
 * Whether the records counted by the flow indicator carry the field of the transport indicator. A flow indicator
 * restricted to a form: the transport indicator must apply to that form and the form must have the question (in any
 * of its versions). A flow indicator reading every form: the transport indicator must read every form too.
 */
async function flowRecordsCarry(c: ContractContext, flow: IndicatorRecord, transport: IndicatorRecord, field: string): Promise<boolean> {
  if (flow.form_key === null) return transport.form_key === null;
  if (transport.form_key !== null && transport.form_key !== flow.form_key) return false;
  const found = await rows<{ one: number }>(
    c.db,
    sql`SELECT 1 AS one FROM form_fields ff JOIN form_versions fv ON fv.id = ff.form_version_id JOIN forms fm ON fm.id = fv.form_id
        WHERE fm.country_id = ${c.countryId}::uuid AND fm.asset_uid = ${flow.form_key} AND (ff.path = ${field} OR ff.name = ${field}) LIMIT 1`,
  );
  return found.length > 0;
}

/**
 * Origin-destination flows between administrative units and the monitoring points (R-MP-3). The indicator comes from the
 * project configuration (`settings.analytics.sitePages.entries` for `in`, `.exits` for `out`): records of that indicator are
 * located at the place of origin (entries) or destination (exits) and carry the monitoring point, so the site-level
 * pre-aggregates already hold every pair. Pairs are rolled up to `level`; units listed in `settings.analytics.map.abroadUnits`
 * are returned apart (`abroad`). A pair below the minimal cell size is suppressed (R-NF-13). `scaleMax` is the largest pair over
 * every period of the step, so that arc widths keep the same scale while the time slider moves. `transport` restricts the
 * flows to one transport mode when the flow records carry it (see `transport` in the result); such a request reads the
 * records live, like any filter on a form field (R-DB-3).
 */
export async function mapFlows(
  c: ContractContext,
  projectId: string,
  f: ResolvedFilters,
  opts: { direction: FlowDirection; level: "region" | "district" | "commune"; day?: string; step: Grain; transport?: string },
) {
  const cfg = await sitePagesConfig(c.db, projectId);
  const ind = await indicatorByCode(c.db, projectId, opts.direction === "in" ? cfg?.entries : cfg?.exits);
  // Transport filter: offered only when the flow records themselves carry the transport mode. The field and the modes
  // come from the project's transport indicator (`sitePages.transport`, a breakdown); nothing is named here.
  const transportInd = await indicatorByCode(c.db, projectId, cfg?.transport);
  const transportDef = transportInd && transportInd.definition.kind === "breakdown" ? transportInd.definition : null;
  const transportOn = Boolean(ind && transportInd && transportDef && (await flowRecordsCarry(c, ind, transportInd, transportDef.field)));
  let modes: { key: string; label: string }[] = [];
  if (transportOn && transportInd) {
    const b = await readBreakdown(c, transportInd, { ...f, from: null, to: null, siteIds: [], siteId: null, unitIds: [], unitId: null }, choiceLabels(transportInd, c.locale));
    modes = b.data.items.map((i) => ({ key: i.key, label: i.label })).sort((x, y) => x.label.localeCompare(y.label));
  }
  if (opts.transport && !transportOn) throw new ServiceError("validation_failed", "The flows of this project cannot be filtered by transport mode");
  const transportFilter: FilterNode | null =
    opts.transport && transportDef ? (transportDef.multiple ? { op: "contains", field: transportDef.field, value: opts.transport } : { op: "eq", field: transportDef.field, value: opts.transport }) : null;
  const fields: FilterNode | null | undefined = transportFilter ? (f.fields ? { op: "and", conditions: [f.fields, transportFilter] } : transportFilter) : f.fields;
  const transport = { configured: Boolean(transportDef), available: transportOn, modes, selected: transportFilter ? (opts.transport as string) : null };
  const min = await minCellSize(c.db, projectId);
  const settings = await mapSettings(c.db, projectId);
  const range = opts.day ? periodOf(opts.day, opts.step) : f.from && f.to ? { from: f.from, to: f.to } : periodOf(c.today ?? todayInZone(), opts.step);
  const len = diffDays(range.to, range.from) + 1;
  const previous = opts.day ? periodOf(addDays(range.from, -1), opts.step) : { from: addDays(range.from, -len), to: addDays(range.from, -1) };
  const empty = {
    direction: opts.direction,
    level: opts.level,
    indicatorId: ind?.id ?? null,
    from: range.from,
    to: range.to,
    previousFrom: previous.from,
    previousTo: previous.to,
    items: [] as FlowItem[],
    abroad: [] as { key: string; label: string; anchor?: [number, number]; value: number | null; previousValue: number | null; suppressed: boolean }[],
    unplaced: 0,
    total: 0 as number | null,
    previousTotal: 0 as number | null,
    scaleMax: 0,
    minCount: min,
    asOf: null as string | null,
    provisionalShare: 0,
    transport,
  };
  if (!ind || ind.kind === "breakdown" || ind.kind === "ratio") return empty;
  // Totals are unknown rather than zero: the screen then falls back on the figures of the points.
  if (settings?.flows === "none") return { ...empty, total: null, previousTotal: null };

  const grain: Grain = opts.day ? opts.step : "day";
  const siteIds = f.siteIds.length ? f.siteIds : null;
  const read = (from: string | null, to: string | null, byPeriod: boolean, g: Grain, withFields: FilterNode | null | undefined = fields): Promise<FactResult> =>
    queryFacts(c.db, { src: src(c), indicator: ind, grain: g, from, to, level: "site", siteIds, states: f.states, formKey: f.formKey, fields: withFields, groupBy: byPeriod ? ["period", "unit", "site"] : ["unit", "site"] });
  const cur = await read(range.from, range.to, false, grain);
  const prev = await read(previous.from, previous.to, false, grain);
  const all = await read(null, null, true, opts.day ? opts.step : "day");
  // A request filtered by transport mode is also compared with the same flows without that filter: a pair whose
  // other modes together are a small cell is hidden too, or it could be found by difference (R-NF-13).
  const curWhole = transportFilter ? await read(range.from, range.to, false, grain, f.fields) : null;
  const prevWhole = transportFilter ? await read(previous.from, previous.to, false, grain, f.fields) : null;

  const unitIds = [...new Set([...cur.rows, ...prev.rows, ...all.rows].map((r) => r.unitId).filter((x): x is string => Boolean(x)))];
  const atLevel = await unitsAtLevel(c.db, src(c), unitIds, opts.level);
  const abroadCfg = new Map((settings?.abroadUnits ?? []).map((a) => [a.code, a]));

  interface Cell {
    value: number;
    n: number;
  }
  const add = (map: Map<string, Cell>, key: string, r: FactRow) => {
    const cell = map.get(key) ?? { value: 0, n: 0 };
    cell.value += r.value;
    cell.n += r.nRecords;
    map.set(key, cell);
  };
  const codeOf = (unitId: string | null) => (unitId ? (atLevel.get(unitId)?.code ?? null) : null);
  const keyOf = (r: FactRow): string | null => {
    const code = codeOf(r.unitId);
    if (!code || !r.siteId) return null;
    return abroadCfg.has(code) ? `abroad|${code}` : `${code}|${r.siteId}`;
  };
  const group = (res: FactResult) => {
    const map = new Map<string, Cell>();
    let unplaced = 0;
    for (const r of res.rows) {
      const key = keyOf(r);
      if (key) add(map, key, r);
      else unplaced += r.value;
    }
    return { map, unplaced };
  };
  const now = group(cur);
  const before = group(prev);
  const nowWhole = curWhole ? group(curWhole).map : null;
  const beforeWhole = prevWhole ? group(prevWhole).map : null;
  const small = (n: number) => min > 0 && n > 0 && n < min;
  /** Hidden: fewer records than the minimal cell size, or, under a transport filter, such a remainder in the other modes. */
  const hiddenCell = (cell: Cell, whole: Map<string, Cell> | null, key: string) => small(cell.n) || (whole ? small((whole.get(key)?.n ?? cell.n) - cell.n) : false);
  // Fixed scale of the arc widths: the largest pair of a period among those that may be shown. A pair below the
  // minimal cell size never sets the scale, or the scale would give its value away.
  let scaleMax = 0;
  const perPeriod = new Map<string, Cell>();
  for (const r of all.rows) {
    const key = keyOf(r);
    if (!key) continue;
    add(perPeriod, `${r.period}|${key}`, r);
  }
  for (const cell of perPeriod.values()) if (!small(cell.n)) scaleMax = Math.max(scaleMax, cell.value);

  const nameOf = new Map<string, string>();
  for (const u of atLevel.values()) if (u.code) nameOf.set(u.code, u.name);
  const items: FlowItem[] = [];
  const abroad: (typeof empty)["abroad"] = [];
  for (const [key, cell] of now.map) {
    const p = before.map.get(key);
    const hidden = hiddenCell(cell, nowWhole, key);
    const value = hidden ? null : cell.value;
    const previousValue = p ? (hiddenCell(p, beforeWhole, key) ? null : p.value) : 0;
    const [a, b] = key.split("|") as [string, string];
    if (a === "abroad") {
      const conf = abroadCfg.get(b);
      abroad.push({ key: b, label: pick(conf?.label, c.locale) ?? nameOf.get(b) ?? b, ...(conf?.anchor ? { anchor: conf.anchor } : {}), value, previousValue, suppressed: hidden });
    } else {
      items.push({
        originCode: opts.direction === "in" ? a : null,
        destCode: opts.direction === "out" ? a : null,
        siteId: b,
        name: nameOf.get(a) ?? a,
        value,
        previousValue,
        suppressed: hidden,
      });
    }
  }
  items.sort((x, y) => (y.value ?? -1) - (x.value ?? -1) || x.name.localeCompare(y.name));
  abroad.sort((x, y) => (y.value ?? -1) - (x.value ?? -1));
  const total = [...now.map.values()].reduce((s, x) => s + x.value, 0) + now.unplaced;
  const previousTotal = [...before.map.values()].reduce((s, x) => s + x.value, 0) + before.unplaced;
  // Complementary suppression: the total minus the pairs shown is what the hidden pairs add up to. When that
  // remainder is itself a small cell (one hidden pair, or a few tiny ones), the total is hidden too. Same rule for
  // the total of a filtered request against the unfiltered one.
  const hiddenRecords = (g: { map: Map<string, Cell> }, whole: Map<string, Cell> | null) => [...g.map].reduce((n, [key, cell]) => n + (hiddenCell(cell, whole, key) ? cell.n : 0), 0);
  const totalHidden = small(cur.nRecords) || small(hiddenRecords(now, nowWhole)) || (curWhole ? small(curWhole.nRecords - cur.nRecords) : false);
  const previousHidden = small(prev.nRecords) || small(hiddenRecords(before, beforeWhole)) || (prevWhole ? small(prevWhole.nRecords - prev.nRecords) : false);
  return {
    ...empty,
    items,
    abroad,
    unplaced: now.unplaced,
    total: totalHidden ? null : total,
    previousTotal: previousHidden ? null : previousTotal,
    scaleMax,
    asOf: buildMeta(ind, cur, { ...f, grain }).asOf,
    provisionalShare: provisionalShare(cur.nRecords, cur.nProvisional),
  };
}

/** Map symbols of a site: shape from `sitePages.sites[code].symbol`, else from the site type of the reference data. */
export const SITE_SYMBOLS = ["airport", "port", "bus", "road", "poe", "fmp", "health", "circle"] as const;
export type SiteSymbol = (typeof SITE_SYMBOLS)[number];

export function siteSymbol(configured: string | undefined, type: string | null): SiteSymbol {
  if (configured && (SITE_SYMBOLS as readonly string[]).includes(configured)) return configured as SiteSymbol;
  if (type === "point_of_entry") return "poe";
  if (type === "flow_monitoring_point") return "fmp";
  if (type === "health_facility") return "health";
  return "circle";
}

function alertSummary(list: AlertView[]) {
  return { count: list.length, critical: list.filter((a) => a.severity === "critical").length };
}

/** Side panel of a unit (by code) or a site (by id) for the displayed period (R-MP-5). */
export async function mapDetail(
  c: ContractContext,
  ind: IndicatorRecord,
  target: { kind: "unit"; code: string; level?: "region" | "district" | "commune" } | { kind: "site"; id: string },
  f: ResolvedFilters,
  dayStr: string,
  step: Grain,
) {
  let unitId: string | null = null;
  let siteId: string | null = null;
  let code = "";
  if (target.kind === "unit") {
    const [u] = await rows<{ id: string; code: string | null }>(
      c.db,
      sql`SELECT id, code FROM ${rel(src(c).units)} WHERE country_id = ${c.countryId}::uuid AND code = ${target.code}::text ${target.level ? sql`AND level = ${target.level}::text` : sql``} LIMIT 1`,
    );
    if (!u) throw new ServiceError("not_found", "Unit not found");
    unitId = u.id;
    code = u.code ?? target.code;
  } else {
    const s = (await sitesById(c.db, src(c), [target.id])).get(target.id);
    if (!s) throw new ServiceError("not_found", "Site not found");
    siteId = s.id;
    code = s.code ?? s.id;
  }
  const p = periodOf(dayStr, step);
  const base = { ...f, grain: step, unitIds: unitId ? [unitId] : [], siteIds: siteId ? [siteId] : [], unitId, siteId };
  const panel = await readPanel(c, ind, { ...base, from: p.from, to: p.to }, { countryId: c.countryId });
  // A site shows its last 30 days, day by day (sparkline of the side panel); a unit its recent periods of the selected step.
  const trend =
    target.kind === "site"
      ? await readSeries(c, ind, { ...base, grain: "day", from: addDays(p.to, -29), to: p.to })
      : await readSeries(c, ind, { ...base, from: null, to: p.to });
  const suppressed = panel.data.suppressed;
  let activity: { lastSubmissionAt: string | null; silentAfterHours: number } | null = null;
  if (siteId) {
    const [last] = await rows<{ last: Date | null }>(
      c.db,
      sql`SELECT max(o.observed_at) AS last FROM ${rel(src(c).observations)} o WHERE o.project_id = ${ind.project_id}::uuid AND o.site_id = ${siteId}::uuid`,
    );
    const cfg = await sitePagesConfig(c.db, ind.project_id);
    const at = last?.last ? new Date(last.last) : null;
    activity = { lastSubmissionAt: at ? at.toISOString() : null, silentAfterHours: cfg?.silentAfterHours ?? 48 };
  }
  return {
    kind: target.kind,
    code,
    name: panel.data.scope.name,
    ...(target.kind === "unit" ? { level: panel.data.scope.level } : {}),
    indicator: { id: ind.id, label: labelOf(ind, c.locale), unit: unitOf(ind, c.locale) ?? "", kind: kindOf(ind) },
    value: panel.data.value,
    trend: suppressed ? [] : trend.data.points.slice(-30).map((q) => ({ date: q.t, value: q.value ?? 0 })),
    latest: panel.data.latest.map((l) => ({ at: l.t, label: labelOf(ind, c.locale), value: l.value })),
    recordCount: panel.data.nRecords,
    stateBreakdown: panel.data.stateBreakdown,
    lastUpdate: panel.data.lastUpdate,
    alerts: alertSummary(panel.data.openAlerts),
    minCount: await minCellSize(c.db, ind.project_id),
    suppressed,
    bySite: panel.data.bySite,
    ...(target.kind === "site" ? { siteHref: `/fmp?site=${encodeURIComponent(siteId as string)}`, ...activity } : {}),
    asOf: panel.meta.asOf,
    provisionalShare: panel.meta.provisionalShare,
  };
}

// ------------------------------------------------------------ site screens

export interface SitePagesConfig {
  entries?: string;
  exits?: string;
  observed?: string;
  origin?: string;
  destination?: string;
  transport?: string;
  /** Indicator code of the sex breakdown (keys `female` / `male`) giving the overall split of a point. */
  sex?: string;
  ageBands?: { key: string; label: LocalizedText; female: string; male: string }[];
  /**
   * Presentation of the share tables. `sort`: `order` follows the list `order`, `count` sorts by count (the list breaks ties).
   * `rounding`: `round` rounds each share on its own (the sum may differ from 100), `largest_remainder` (default) keeps the sum at 100.
   */
  tables?: Partial<Record<SiteTable, { sort?: "order" | "count"; order?: string[]; rounding?: "round" | "largest_remainder" }>>;
  silentAfterHours?: number;
  /** Forms listed on the page of a point (only those that have records at the point), in this order. */
  forms?: { formKey: string; name: string; version?: string }[];
  /** Record fields that tell whether the place of a record is resolved (flag = "yes") and its label. */
  unresolved?: { flagField: string; labelField: string };
  /** Per point (by site code): presentation text, staffing and the declared daily average of individuals observed. */
  sites?: Record<
    string,
    {
      description?: LocalizedText;
      collectionSchedule?: LocalizedText;
      enumerators?: number;
      supervisors?: number;
      dailyAverageObserved?: number;
      /** Map symbol of the point (airport, port, bus, road...); defaults to the site type. */
      symbol?: string;
    }
  >;
}

export type SiteTable = "origin" | "destination" | "transport";

async function siteCodeOf(c: ContractContext, siteId: string): Promise<string | null> {
  return (await sitesById(c.db, src(c), [siteId])).get(siteId)?.code ?? null;
}

export async function sitePagesConfig(db: Executor, projectId: string): Promise<SitePagesConfig | null> {
  const [r] = await rows<{ cfg: SitePagesConfig | null }>(db, sql`SELECT settings #> '{analytics,sitePages}' AS cfg FROM projects WHERE id = ${projectId}::uuid`);
  return r?.cfg ?? null;
}

async function indicatorByCode(db: Executor, projectId: string, code: string | undefined): Promise<IndicatorRecord | null> {
  if (!code) return null;
  const [r] = await rows<{ id: string }>(db, sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND code = ${code} AND status = 'active'`);
  return r ? findIndicator(db, r.id) : null;
}

const sitePct = (counts: number[], total: number) => largestRemainder(counts, total);

export async function siteKpis(c: ContractContext, projectId: string, siteId: string, f: ResolvedFilters) {
  const cfg = await sitePagesConfig(c.db, projectId);
  const entriesInd = await indicatorByCode(c.db, projectId, cfg?.entries);
  const exitsInd = await indicatorByCode(c.db, projectId, cfg?.exits);
  const fs = { ...f, siteIds: [siteId], siteId, unitIds: [], unitId: null };
  const min = await minCellSize(c.db, projectId);
  const empty = { asOf: null as string | null, provisionalShare: 0, dailyAverageObserved: null, entriesTotal: null, exitsTotal: null, entriesShare: null, minCount: min };
  if (!entriesInd && !exitsInd) return empty;
  const parts = await Promise.all(
    [entriesInd, exitsInd].map(async (ind) => (ind ? await queryScopes(c, ind, fs, { groupBy: [] }) : null)),
  );
  const [e, x] = parts;
  const records = (e?.nRecords ?? 0) + (x?.nRecords ?? 0);
  const eTot = entriesInd && e ? (e.rows[0] ? valueOf(entriesInd, e.rows[0]) : 0) : null;
  const xTot = exitsInd && x ? (x.rows[0] ? valueOf(exitsInd, x.rows[0]) : 0) : null;
  const total = (eTot ?? 0) + (xTot ?? 0);
  // Average per day with data over the period.
  const daily = entriesInd ? await queryScopes(c, entriesInd, { ...fs, grain: "day" }, { groupBy: ["period"] }) : null;
  const days = daily ? daily.rows.length : 0;
  const code = await siteCodeOf(c, siteId);
  const declared = code ? cfg?.sites?.[code]?.dailyAverageObserved : undefined;
  const nProv = (e?.nProvisional ?? 0) + (x?.nProvisional ?? 0);
  const low = min > 0 && records > 0 && records < min;
  return {
    asOf: (entriesInd ?? exitsInd)?.computed_at?.toISOString() ?? null,
    provisionalShare: provisionalShare(records, nProv),
    dailyAverageObserved: low ? null : (declared ?? (days ? roundTo(total / days, 1) : null)),
    entriesTotal: low ? null : eTot,
    exitsTotal: low ? null : xTot,
    entriesShare: low || !total || eTot === null ? null : roundTo((eTot / total) * 100, 1),
    minCount: min,
  };
}

export async function siteMeta(c: ContractContext, projectId: string, siteId: string) {
  const cfg = await sitePagesConfig(c.db, projectId);
  const obs = rel(src(c).observations);
  const forms = await rows<{ form_key: string; last: Date | null }>(
    c.db,
    sql`SELECT o.form_key, max(o.observed_at) AS last FROM ${obs} o WHERE o.project_id = ${projectId}::uuid AND o.site_id = ${siteId}::uuid GROUP BY o.form_key ORDER BY o.form_key`,
  );
  let names = new Map<string, string>();
  if (!cfg?.forms?.length) {
    try {
      const f = await rows<{ asset_uid: string; name: string }>(c.db, sql`SELECT asset_uid, name FROM forms WHERE asset_uid = ANY(${sql.raw(`ARRAY[${forms.map((x) => `'${x.form_key.replace(/'/g, "''")}'`).join(",") || "''"}]::text[]`)})`);
      names = new Map(f.map((x) => [x.asset_uid, x.name]));
    } catch {
      /* forms table not available (synthetic source) */
    }
  }
  const last = forms.reduce<Date | null>((a, x) => (x.last && (!a || x.last > a) ? x.last : a), null);
  const present = new Set(forms.map((x) => x.form_key));
  const listed = cfg?.forms?.length
    ? cfg.forms.filter((x) => present.has(x.formKey)).map((x) => ({ name: x.name, ...(x.version ? { version: x.version } : {}) }))
    : forms.map((x) => ({ name: names.get(x.form_key) ?? x.form_key }));
  const code = await siteCodeOf(c, siteId);
  const page = code ? cfg?.sites?.[code] : undefined;
  // Distinct labels of the point that could not be resolved to an administrative unit.
  let unresolved = 0;
  if (cfg?.unresolved) {
    const [u] = await rows<{ n: string }>(
      c.db,
      sql`SELECT count(DISTINCT o.data ->> ${cfg.unresolved.labelField})::text AS n FROM ${obs} o
          WHERE o.project_id = ${projectId}::uuid AND o.site_id = ${siteId}::uuid AND o.data ->> ${cfg.unresolved.flagField} = 'yes'`,
    );
    unresolved = Number(u?.n ?? 0);
  }
  return {
    description: pick(page?.description, c.locale),
    forms: listed,
    collectionSchedule: pick(page?.collectionSchedule, c.locale),
    lastSubmissionAt: last ? last.toISOString() : null,
    silentAfterHours: cfg?.silentAfterHours ?? 48,
    unresolvedLabelCount: unresolved,
  };
}

/** Share table of a breakdown indicator at one monitoring point, or over the points of the filters when `siteId` is null. */
export async function shareTable(c: ContractContext, projectId: string, siteId: string | null, code: string | undefined, f: ResolvedFilters, table?: SiteTable) {
  const ind = await indicatorByCode(c.db, projectId, code);
  const min = await minCellSize(c.db, projectId);
  if (!ind || ind.kind !== "breakdown") return { asOf: null, provisionalShare: 0, base: 0, minCount: min, rows: [] };
  const scope = siteId ? { ...f, siteIds: [siteId], siteId, unitIds: [], unitId: null } : { ...f, unitIds: [], unitId: null };
  const b = await readBreakdown(c, ind, scope, choiceLabels(ind, c.locale));
  const spec = table ? (await sitePagesConfig(c.db, projectId))?.tables?.[table] : undefined;
  let items = b.data.items;
  if (spec?.order?.length) {
    const order = spec.order;
    const rank = new Map(order.map((k, i) => [k, i]));
    const at = (k: string) => rank.get(k) ?? order.length;
    items = [...items].sort((x, y) => (spec.sort === "order" ? at(x.key) - at(y.key) : (y.count ?? 0) - (x.count ?? 0) || at(x.key) - at(y.key)));
  }
  return {
    asOf: b.meta.asOf,
    provisionalShare: b.meta.provisionalShare,
    base: b.data.base ?? 0,
    minCount: min,
    rows: items.map((i) => ({
      key: i.key,
      label: i.label,
      count: i.count,
      share: spec?.rounding === "round" && i.share !== null ? Math.round(i.share * 100) : i.sharePct,
      ...(b.data.suppressed ? { suppressed: true } : {}),
    })),
  };
}

export async function siteProfile(c: ContractContext, projectId: string, siteId: string, f: ResolvedFilters) {
  const cfg = await sitePagesConfig(c.db, projectId);
  const min = await minCellSize(c.db, projectId);
  const k = await siteKpis(c, projectId, siteId, f);
  let direction: { entries: number; exits: number } | null = null;
  if (k.entriesTotal !== null && k.exitsTotal !== null && k.entriesTotal + k.exitsTotal > 0) {
    const [a, b] = sitePct([k.entriesTotal, k.exitsTotal], k.entriesTotal + k.exitsTotal);
    direction = { entries: a as number, exits: b as number };
  }
  const bands = [];
  let bandFemale = 0;
  let bandMale = 0;
  let bandHidden = false;
  for (const band of cfg?.ageBands ?? []) {
    const fi = await indicatorByCode(c.db, projectId, band.female);
    const mi = await indicatorByCode(c.db, projectId, band.male);
    const fs = { ...f, siteIds: [siteId], siteId, unitIds: [], unitId: null };
    const fv = fi ? ((await queryScopes(c, fi, fs, { groupBy: [] })).rows[0]?.value ?? 0) : 0;
    const mv = mi ? ((await queryScopes(c, mi, fs, { groupBy: [] })).rows[0]?.value ?? 0) : 0;
    const base = fv + mv;
    const low = min > 0 && base > 0 && base < min;
    const [pf, pm] = base ? sitePct([fv, mv], base) : [0, 0];
    bandFemale += fv;
    bandMale += mv;
    bandHidden ||= low;
    bands.push({ key: band.key, label: pick(band.label, c.locale) ?? band.key, female: low ? 0 : (pf as number), male: low ? 0 : (pm as number), base: low ? 0 : base });
  }
  const transport = await shareTable(c, projectId, siteId, cfg?.transport, f, "transport");
  // Overall split of the interviewed people (all ages, including those outside the configured bands).
  let sexShare: { female: number; male: number; base: number } | null = null;
  if (cfg?.sex) {
    const sx = await shareTable(c, projectId, siteId, cfg.sex, f);
    const fc = sx.rows.find((r) => r.key === "female")?.count ?? 0;
    const mc = sx.rows.find((r) => r.key === "male")?.count ?? 0;
    if (sx.base > 0 && fc + mc > 0 && !sx.rows.some((r) => "suppressed" in r)) {
      const [pf, pm] = sitePct([fc, mc], fc + mc);
      sexShare = { female: pf as number, male: pm as number, base: fc + mc };
    }
  }
  // Without a "sex" question (a register counts men, women, boys and girls per group), the overall split is the sum of
  // the bands. Not given when a band is hidden: the total would reveal it by subtraction.
  if (!cfg?.sex && bands.length && !bandHidden && bandFemale + bandMale > 0) {
    const [pf, pm] = sitePct([bandFemale, bandMale], bandFemale + bandMale);
    sexShare = { female: pf as number, male: pm as number, base: bandFemale + bandMale };
  }
  return {
    asOf: k.asOf ?? transport.asOf,
    provisionalShare: k.provisionalShare,
    base: transport.base,
    minCount: min,
    directionShare: direction,
    sexShare,
    femaleShareByAgeBand: bands,
    transportModes: transport.rows,
  };
}

/**
 * Zone label of the monitoring points: `settings.analytics.hub` when configured, otherwise "<hub> · <region>" derived from the
 * active sites and their administrative units (hub = unit name without its trailing roman numeral, e.g. "Mahajanga I" gives "Mahajanga").
 */
async function siteZone(c: ContractContext, projectId: string, sites: { adminUnitId: string | null; status: string }[]): Promise<string | null> {
  const [cfg] = await rows<{ hub: string | null }>(c.db, sql`SELECT settings #>> '{analytics,hub}' AS hub FROM projects WHERE id = ${projectId}::uuid`);
  if (cfg?.hub) return cfg.hub;
  const unitIds = [...new Set(sites.filter((s) => s.status === "active" && s.adminUnitId).map((s) => s.adminUnitId as string))];
  if (unitIds.length !== 1) return null;
  const units = await unitsById(c.db, src(c), unitIds);
  const unit = units.get(unitIds[0] as string);
  if (!unit) return null;
  let region: string | null = unit.level === "region" ? unit.name : unit.parentName;
  if (unit.level === "commune" && unit.parentId) region = (await unitsById(c.db, src(c), [unit.parentId])).get(unit.parentId)?.parentName ?? region;
  const hub = unit.name.replace(/\s+(?:[IVX]+)$/, "");
  return region && region !== hub ? `${hub} · ${region}` : hub;
}

/** Sites of a project for site pickers: id, short label, localised name, type and status. */
export async function siteList(c: ContractContext, projectId: string) {
  const sites = await listSites(c.db, src(c), c.countryId, projectId);
  return {
    items: sites.map((s) => ({
      id: s.id,
      shortName: s.name,
      name: { fr: s.name, en: s.name },
      type: "site",
      status: s.status,
    })),
  };
}


export async function siteSummary(c: ContractContext, projectId: string) {
  const sites = await listSites(c.db, src(c), c.countryId, projectId);
  const active = sites.filter((s) => s.status === "active");
  const cfg = await sitePagesConfig(c.db, projectId);
  const staff = cfg?.sites ? active.map((s) => (s.code ? cfg.sites?.[s.code] : undefined)).filter((x) => x !== undefined) : [];
  return {
    zone: await siteZone(c, projectId, sites),
    activeSites: active.length,
    ...(staff.length ? { enumeratorCount: staff.reduce((a, x) => a + (x.enumerators ?? 0), 0), supervisorCount: staff.reduce((a, x) => a + (x.supervisors ?? 0), 0) } : {}),
  };
}

export async function seriesBySite(c: ContractContext, codes: string[], projectId: string, f: ResolvedFilters) {
  const series = [];
  let asOf = null as string | null;
  let records = 0;
  let prov = 0;
  for (const code of codes) {
    const ind = await indicatorByCode(c.db, projectId, code);
    if (!ind) continue;
    const s = await readSeries(c, ind, f);
    const cur: string | null = s.meta.asOf;
    asOf = asOf && cur ? (asOf < cur ? asOf : cur) : (asOf ?? cur);
    records += s.meta.nRecords;
    prov += s.meta.nRecords * s.meta.provisionalShare;
    series.push({ key: ind.code, label: labelOf(ind, c.locale), points: s.data.points.map((p) => ({ x: p.t, y: p.value })) });
  }
  return { asOf, provisionalShare: records ? prov / records : 0, series, minCount: await minCellSize(c.db, projectId) };
}

/**
 * Overview of the flows of a project ("Flows and analyses" screen): observed passages, entries and exits over the
 * period, entries and exits week by week, the transport modes, and the figures of each monitoring point. Every
 * indicator comes from `settings.analytics.sitePages`; a role the project has not configured is returned as null,
 * never guessed. The filters may restrict to one point (`siteId`). The minimal cell size applies to the totals and
 * to each point (R-NF-13): a hidden figure is null and flagged `suppressed`, a total that would give a hidden point
 * by difference is hidden, and the weekly series of a hidden total is hidden.
 */
export async function flowsOverview(c: ContractContext, projectId: string, f: ResolvedFilters) {
  const cfg = await sitePagesConfig(c.db, projectId);
  const min = await minCellSize(c.db, projectId);
  const roles = { observed: await indicatorByCode(c.db, projectId, cfg?.observed), entries: await indicatorByCode(c.db, projectId, cfg?.entries), exits: await indicatorByCode(c.db, projectId, cfg?.exits) };
  const scope = { ...f, unitIds: [], unitId: null };
  const countable = (ind: IndicatorRecord | null): ind is IndicatorRecord => Boolean(ind && ind.kind !== "breakdown" && ind.kind !== "ratio");
  let records = 0;
  let provisional = 0;
  let asOf: string | null = null;
  const total = async (ind: IndicatorRecord | null): Promise<{ value: number | null; suppressed: boolean } | null> => {
    if (!countable(ind)) return null;
    const r = await queryScopes(c, ind, scope, { groupBy: [] });
    records += r.nRecords;
    provisional += r.nProvisional;
    const at = ind.computed_at?.toISOString() ?? null;
    asOf = asOf && at ? (asOf < at ? asOf : at) : (asOf ?? at);
    const low = min > 0 && r.nRecords > 0 && r.nRecords < min;
    return { value: low ? null : r.rows[0] ? valueOf(ind, r.rows[0]) : 0, suppressed: low };
  };
  const raw = { observed: await total(roles.observed), entries: await total(roles.entries), exits: await total(roles.exits) };

  // Figures of each point: one read per role at site level, grouped by point. `hiddenRecords` adds up the records of
  // the points whose figure is hidden.
  const perSite = async (ind: IndicatorRecord | null) => {
    const out = Object.assign(new Map<string, { value: number | null; suppressed: boolean }>(), { hiddenRecords: 0 });
    if (!countable(ind)) return out;
    const r = await queryFacts(c.db, {
      src: src(c),
      indicator: ind,
      level: "site",
      grain: f.grain,
      from: f.from,
      to: f.to,
      siteIds: f.siteIds.length ? f.siteIds : null,
      states: f.states,
      formKey: f.formKey,
      fields: f.fields,
      groupBy: ["site"],
    });
    for (const row of r.rows) {
      if (!row.siteId) continue;
      const low = min > 0 && row.nRecords > 0 && row.nRecords < min;
      if (low) out.hiddenRecords += row.nRecords;
      out.set(row.siteId, { value: low ? null : valueOf(ind, row), suppressed: low });
    }
    return out;
  };
  const [obs, ent, exi] = await Promise.all([perSite(roles.observed), perSite(roles.entries), perSite(roles.exits)]);
  // A total minus the points shown gives the points hidden: when those are together a small cell (one hidden point
  // always is), the total is hidden too (R-NF-13).
  const guarded = (t: { value: number | null; suppressed: boolean } | null, hiddenRecords: number) =>
    t && !t.suppressed && hiddenRecords > 0 && hiddenRecords < min ? { value: null, suppressed: true } : t;
  const totals = { observed: guarded(raw.observed, obs.hiddenRecords), entries: guarded(raw.entries, ent.hiddenRecords), exits: guarded(raw.exits, exi.hiddenRecords) };

  // Entries and exits week by week. A series whose total is hidden is hidden as a whole: its weeks add up to it.
  const weekly: { key: string; label: string; points: { x: string; y: number | null; suppressed?: boolean }[] }[] = [];
  for (const [ind, shown] of [[roles.entries, totals.entries], [roles.exits, totals.exits]] as const) {
    if (!ind) continue;
    const s = await readSeries(c, ind, { ...scope, grain: "week" });
    const hide = Boolean(shown?.suppressed) || (min > 0 && s.meta.nRecords > 0 && s.meta.nRecords < min);
    weekly.push({ key: ind.code, label: labelOf(ind, c.locale), points: s.data.points.map((p) => ({ x: p.t, y: hide ? null : p.value, ...(hide ? { suppressed: true } : {}) })) });
  }
  const listed = (await listSites(c.db, src(c), c.countryId, projectId)).filter((site) => (f.siteIds.length ? f.siteIds.includes(site.id) : site.status === "active" || obs.has(site.id) || ent.has(site.id) || exi.has(site.id)));
  // Passages of a point: the "observed" indicator when the project has one, else its entries plus its exits.
  const passages = (id: string): { value: number | null; suppressed: boolean } | null => {
    if (roles.observed) return obs.get(id) ?? { value: 0, suppressed: false };
    if (!roles.entries && !roles.exits) return null;
    const parts = [roles.entries ? (ent.get(id) ?? { value: 0, suppressed: false }) : null, roles.exits ? (exi.get(id) ?? { value: 0, suppressed: false }) : null].filter(
      (x): x is { value: number | null; suppressed: boolean } => x !== null,
    );
    return parts.some((x) => x.suppressed) ? { value: null, suppressed: true } : { value: parts.reduce((a, x) => a + (x.value ?? 0), 0), suppressed: false };
  };
  const sites = listed.map((site) => ({ id: site.id, code: site.code, name: site.name, type: site.type, passages: passages(site.id), entries: roles.entries ? (ent.get(site.id) ?? { value: 0, suppressed: false }) : null, exits: roles.exits ? (exi.get(site.id) ?? { value: 0, suppressed: false }) : null }));
  // Share of each point in the passages shown; hidden as soon as one point is hidden, so that it cannot be deduced.
  const anyHidden = sites.some((x) => x.passages?.suppressed);
  const sum = sites.reduce((a, x) => a + (x.passages?.value ?? 0), 0);
  const shares = !anyHidden && sum > 0 ? sitePct(sites.map((x) => x.passages?.value ?? 0), sum) : null;

  const observedTotal = totals.observed ?? (totals.entries || totals.exits ? (totals.entries?.suppressed || totals.exits?.suppressed ? { value: null, suppressed: true } : { value: (totals.entries?.value ?? 0) + (totals.exits?.value ?? 0), suppressed: false }) : null);
  return {
    from: f.from,
    to: f.to,
    asOf,
    provisionalShare: provisionalShare(records, provisional),
    minCount: min,
    configured: { observed: Boolean(roles.observed), entries: Boolean(roles.entries), exits: Boolean(roles.exits), transport: Boolean(cfg?.transport) },
    totals: { observed: observedTotal, entries: totals.entries, exits: totals.exits },
    weekly,
    transport: await shareTable(c, projectId, null, cfg?.transport, scope, "transport"),
    sites: sites.map((x, i) => ({ ...x, share: shares ? (shares[i] as number) : null })),
  };
}

/** Accessible project for a site-level call that does not carry `projectId`. */
export async function projectForSite(db: Executor, user: SessionUser, projectId: string | undefined, siteId?: string, source: SourceRelations = PRODUCTION_SOURCE): Promise<{ id: string; countryId: string }> {
  if (projectId) {
    const p = await requireProject(db, user, projectId, "data:read");
    return { id: p.id, countryId: p.countryId };
  }
  const list = await rows<{ id: string; country_id: string }>(
    db,
    sql`SELECT p.id, p.country_id FROM projects p WHERE p.settings #> '{analytics,sitePages}' IS NOT NULL AND p.status = 'active'
        ${siteId ? sql`AND EXISTS (SELECT 1 FROM ${rel(source.observations)} o WHERE o.project_id = p.id AND o.site_id = ${siteId}::uuid)` : sql``} ORDER BY p.created_at`,
  );
  for (const p of list) {
    try {
      await requireProject(db, user, p.id, "data:read");
      return { id: p.id, countryId: p.country_id };
    } catch {
      /* not readable: try the next one */
    }
  }
  throw new ServiceError("not_found", "No readable project is configured for this site");
}

// ------------------------------------------------------------------- survey

export async function surveyForms(c: ContractContext, projectId: string) {
  const list = await rows<{ form_key: string }>(
    c.db,
    sql`SELECT DISTINCT form_key FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active' AND kind = 'breakdown' AND form_key IS NOT NULL AND display->>'questionType' IS NOT NULL ORDER BY form_key`,
  );
  const names = await formNames(c.db, list.map((x) => x.form_key));
  return list.map((x) => ({ formId: x.form_key, name: names.get(x.form_key) ?? x.form_key }));
}

async function formNames(db: Executor, keys: string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map();
  try {
    const r = await rows<{ asset_uid: string; name: string }>(db, sql`SELECT asset_uid, name FROM forms WHERE asset_uid = ANY(${sql.raw(`ARRAY[${keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(",")}]::text[]`)})`);
    return new Map(r.map((x) => [x.asset_uid, x.name]));
  } catch {
    return new Map();
  }
}

const YES = new Set(["yes", "oui", "1", "true", "y"]);

export async function surveyQuestions(c: ContractContext, projectId: string, formId: string, f: ResolvedFilters) {
  const inds = await rows<{ id: string }>(
    c.db,
    sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active' AND kind = 'breakdown' AND form_key = ${formId} ORDER BY COALESCE((display->>'sortOrder')::int, 100), code`,
  );
  const items = [];
  for (const r of inds) {
    const ind = (await findIndicator(c.db, r.id))!;
    const d = ind.display as {
      questionType?: "single" | "multiple" | "yesno";
      favourable?: "up" | "down";
      /** Keys of the answers in the order of the form; answers nobody gave are listed with a count of 0. */
      choiceOrder?: string[];
      /** `round`: each share rounded on its own (the sum of a question may differ from 100) instead of the largest remainder method. */
      shareRounding?: "round";
      /** `respondents`: shares on all respondents of the form, unanswered included, instead of the answering ones. */
      shareBase?: "respondents";
    };
    const b: { data: BreakdownResult; meta: ReturnType<typeof buildMeta> } = await readBreakdown(c, ind, f, choiceLabels(ind, c.locale));
    const type = d.questionType ?? (ind.definition.kind === "breakdown" && ind.definition.multiple ? "multiple" : "single");
    const yes = b.data.items.find((i) => YES.has(i.key.toLowerCase()));
    const answering = b.data.base ?? 0;
    const base = d.shareBase === "respondents" && !b.data.suppressed ? answering + (b.data.missing ?? 0) : answering;
    const rounded = d.shareRounding === "round";
    const shareOf = (count: number, fallback: number | null) => (rounded && base ? Math.round((count / base) * 100) : fallback);
    let list: { key: string; label: string; count: number | null; share: number | null }[] = b.data.items.map((i) => ({ key: i.key, label: i.label, count: i.count, share: shareOf(i.count ?? 0, i.sharePct) }));
    if (d.choiceOrder?.length && !b.data.suppressed && type !== "yesno") {
      const labels = choiceLabels(ind, c.locale);
      const order = d.choiceOrder;
      for (const k of order) if (!list.some((x) => x.key === k)) list.push({ key: k, label: labels[k] ?? k, count: 0, share: 0 });
      const at = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
      list = [...list].sort((x, y) => at(x.key) - at(y.key) || (y.count ?? 0) - (x.count ?? 0));
    }
    items.push({
      questionKey: ind.code,
      label: ind.name,
      type,
      base,
      ...(type === "yesno"
        ? { yesShare: b.data.suppressed || !base ? null : rounded ? Math.round(((yes?.count ?? 0) / base) * 100) : roundTo(((yes?.count ?? 0) / base) * 100, 1) }
        : {}),
      ...(type !== "yesno"
        ? { choices: list.map((i) => ({ choiceKey: i.key, label: i.label, count: i.count, share: i.share, ...(b.data.suppressed ? { suppressed: true } : {}) })) }
        : {}),
      ...(d.favourable ? { favourable: d.favourable } : {}),
      suppressed: b.data.suppressed,
      asOf: b.meta.asOf,
      provisionalShare: b.meta.provisionalShare,
    });
  }
  return items;
}

export async function surveySummary(c: ContractContext, projectId: string, formId: string, f: ResolvedFilters) {
  const qs = await surveyQuestions(c, projectId, formId, f);
  const names = await formNames(c.db, [formId]);
  const min = await minCellSize(c.db, projectId);
  const [cfg] = await rows<{ d: LocalizedText | null }>(c.db, sql`SELECT settings #> '{analytics,survey,description}' AS d FROM projects WHERE id = ${projectId}::uuid`);
  return {
    form: { name: names.get(formId) ?? formId },
    ...(cfg?.d ? { description: cfg.d } : {}),
    respondentCount: qs.reduce((a, q) => Math.max(a, q.base), 0),
    asOf: qs[0]?.asOf ?? null,
    provisionalShare: qs[0]?.provisionalShare ?? 0,
    minCount: min,
  };
}
