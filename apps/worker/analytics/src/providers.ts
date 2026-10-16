import { sql } from "drizzle-orm";
import { getExportableStates, type Db, type Executor } from "@mdp/db";
import type {
  BreakdownResult,
  ExportableBatchProvider,
  ExportableRow,
  IndicatorCatalogEntry,
  IndicatorMeta,
  IndicatorValue,
  IndicatorValueProvider,
  ReportAlert,
  ReportDataProvider,
  SeriesResult,
  ValuesResult,
} from "@mdp/integrations";
import { registerProviders, suppressSmallCells } from "@mdp/integrations";
import type { DatasetState, UnitLevel } from "@mdp/shared";
import { choiceLabels } from "./contract";
import { queryFacts, valueOf } from "./facts";
import { minCellSize } from "./read";
import { sitesById } from "./geo";
import { findIndicator, type IndicatorRecord } from "./indicators";
import { PRODUCTION_SOURCE, rows, textArray, type SourceRelations } from "./source";

/**
 * Providers handed to backend-integrations (reports, DHIS2, flat-file exports): they read the same pre-aggregates as
 * the dashboards, so a report and a screen always agree. Rows only carry aggregates (R-NF-13, R-RP-7).
 */

const STATE_ORDER: DatasetState[] = ["ingested", "provisional", "under_review", "regional_review", "rejected", "validated", "published"];

/** The least advanced state present, so that a figure containing provisional records is never labelled validated. */
export function leastAdvancedState(states: readonly DatasetState[]): DatasetState {
  let best: DatasetState = "published";
  for (const s of states) if (STATE_ORDER.indexOf(s) < STATE_ORDER.indexOf(best)) best = s;
  return best;
}

interface Period {
  start: string;
  end: string;
}

/** Breakdown indicators (categories) are only returned when named in `codes`: reports ask for what their template uses. */
async function indicatorsOf(db: Executor, projectId: string, codes?: string[], withBreakdowns = false): Promise<IndicatorRecord[]> {
  const list = await rows<{ id: string }>(
    db,
    sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active'
        ${codes?.length && withBreakdowns ? sql`` : sql`AND kind <> 'breakdown'`}
        ${codes?.length ? sql`AND code = ANY(${textArray(codes)})` : sql``} ORDER BY code`,
  );
  const out: IndicatorRecord[] = [];
  for (const r of list) {
    const ind = await findIndicator(db, r.id);
    if (ind) out.push(ind);
  }
  return out;
}

interface GeoRow {
  code: string;
  name: string;
  value: number | null;
  states: DatasetState[];
  unitId: string | null;
  kind?: "unit" | "site" | "category";
  /** Number of records behind the value (small-cell suppression). */
  nRecords: number;
  /** Level of an administrative unit, so that siblings are suppressed together. */
  level?: UnitLevel;
}

/**
 * Suppression group of a value (R-NF-15), with the rules of the screens: the national total "*" is never suppressed;
 * units (of one level) and sites are suppressed cell by cell when built on fewer records than the threshold, with a
 * secondary cell per group; the categories of a breakdown are handled as a whole (see suppressValues).
 */
function groupOf(v: { indicatorCode: string; geographyCode: string; geographyKind?: string; level?: string }): string | null {
  if (v.geographyCode === "*" || v.geographyKind === "category") return null;
  return `${v.indicatorCode}|${v.geographyKind ?? "unit"}|${v.level ?? ""}`;
}

/**
 * Server-side small-cell suppression of the values handed to reports and to the AI payload. A breakdown whose base
 * (records of the period) is below the threshold loses all its categories, as on the screens (readBreakdown).
 */
export function suppressValues(raw: readonly (IndicatorValue & { level?: UnitLevel })[], minCellSize: number): IndicatorValue[] {
  const smallBreakdowns = new Set(
    raw.filter((v) => v.geographyCode === "*" && minCellSize > 0 && typeof v.base === "number" && v.base > 0 && v.base < minCellSize).map((v) => v.indicatorCode),
  );
  return suppressSmallCells(raw, minCellSize, groupOf).map(({ level: _level, ...v }) =>
    v.geographyKind === "category" && smallBreakdowns.has(v.indicatorCode) ? { ...v, value: null, suppressed: true } : v,
  );
}

async function valuesFor(db: Executor, src: SourceRelations, ind: IndicatorRecord, period: Period, states: DatasetState[], geographyCodes?: string[]): Promise<GeoRow[]> {
  const base = { src, indicator: ind, grain: "day" as const, from: period.start, to: period.end, states };
  const out: GeoRow[] = [];
  const wantsCountry = !geographyCodes || geographyCodes.includes("*");
  if (wantsCountry) {
    const r = await queryFacts(db, { ...base, level: "country", groupBy: [] });
    const row = r.rows[0];
    if (row && row.nRecords > 0) out.push({ code: "*", name: "*", value: valueOf(ind, row), states: row.states, unitId: null, nRecords: row.nRecords });
  }
  const codes = geographyCodes?.filter((c) => c !== "*");
  if (!geographyCodes || codes?.length) {
    // Units addressed by code (any level) or, by default, every district.
    const units = await rows<{ id: string; level: UnitLevel; code: string; name: string }>(
      db,
      codes?.length
        ? sql`SELECT id, level, code, name FROM ${sql.raw(src.units)} WHERE code = ANY(${textArray(codes)})`
        : sql`SELECT id, level, code, name FROM ${sql.raw(src.units)} WHERE level = 'district' AND code IS NOT NULL`,
    );
    const byLevel = new Map<UnitLevel, typeof units>();
    for (const u of units) byLevel.set(u.level, [...(byLevel.get(u.level) ?? []), u]);
    for (const [level, list] of byLevel) {
      const r = await queryFacts(db, { ...base, level, groupBy: ["unit"] });
      for (const row of r.rows) {
        const u = list.find((x) => x.id === row.unitId);
        if (u && row.nRecords > 0) out.push({ code: u.code, name: u.name, value: valueOf(ind, row), states: row.states, unitId: u.id, nRecords: row.nRecords, level });
      }
    }
  }
  return out;
}

/** One row per monitoring site (reports: "flows by site"). With a code list, only the sites it names. */
async function siteValues(db: Executor, src: SourceRelations, ind: IndicatorRecord, period: Period, states: DatasetState[], codes?: string[]): Promise<GeoRow[]> {
  const r = await queryFacts(db, { src, indicator: ind, grain: "day", from: period.start, to: period.end, states, level: "site", groupBy: ["site"] });
  const sites = await sitesById(db, src, r.rows.map((x) => x.siteId).filter((x): x is string => Boolean(x)));
  const out: GeoRow[] = [];
  for (const row of r.rows) {
    const s = row.siteId ? sites.get(row.siteId) : undefined;
    if (!s || !s.code || row.nRecords <= 0) continue;
    if (codes && !codes.includes(s.code)) continue;
    out.push({ code: s.code, name: s.name, value: valueOf(ind, row), states: row.states, unitId: null, kind: "site", nRecords: row.nRecords });
  }
  return out;
}

/** The categories of a breakdown indicator at country level, plus its base ("*"), so that shares can be derived. */
async function categoryValues(db: Executor, src: SourceRelations, ind: IndicatorRecord, period: Period, states: DatasetState[]): Promise<GeoRow[]> {
  const base = { src, indicator: ind, grain: "day" as const, from: period.start, to: period.end, states, level: "country" as const };
  const labels = choiceLabels(ind, "fr");
  const out: GeoRow[] = [];
  const total = (await queryFacts(db, { ...base, groupBy: [] })).rows[0];
  if (total && total.nRecords > 0) out.push({ code: "*", name: "*", value: valueOf(ind, total), states: total.states, unitId: null, nRecords: total.nRecords });
  const cats = await queryFacts(db, { ...base, groupBy: ["category"] });
  for (const row of cats.rows) {
    if (!row.category || row.nRecords <= 0) continue;
    out.push({ code: row.category, name: labels[row.category] ?? row.category, value: valueOf(ind, row), states: row.states, unitId: null, kind: "category", nRecords: row.nRecords });
  }
  return out;
}

async function siteIdOf(db: Executor, src: SourceRelations, code: string): Promise<string | null> {
  const [r] = await rows<{ id: string }>(db, sql`SELECT id FROM ${sql.raw(src.sites)} WHERE code = ${code} LIMIT 1`);
  return r?.id ?? null;
}

async function dataAsOf(db: Executor, projectId: string): Promise<string> {
  const [cut] = await rows<{ t: Date | null }>(db, sql`SELECT max(COALESCE(changed_at, computed_at)) AS t FROM indicator_runs WHERE project_id = ${projectId}::uuid`);
  return (cut?.t ?? new Date(0)).toISOString();
}

export function createAnalyticsProviders(
  db: Db,
  src: SourceRelations = PRODUCTION_SOURCE,
): { indicators: IndicatorValueProvider; batches: ExportableBatchProvider; report: ReportDataProvider } {
  const indicators: IndicatorValueProvider = {
    async getValues(q): Promise<ValuesResult> {
      const inds = await indicatorsOf(db, q.projectId, q.indicatorCodes, true);
      const raw: (IndicatorValue & { level?: UnitLevel })[] = [];
      for (const ind of inds) {
        const geo =
          ind.kind === "breakdown"
            ? await categoryValues(db, src, ind, q.period, q.states)
            : [
                ...(await valuesFor(db, src, ind, q.period, q.states, q.geographyCodes)),
                ...(await siteValues(db, src, ind, q.period, q.states, q.geographyCodes ? q.geographyCodes.filter((c) => c !== "*") : undefined)),
              ];
        for (const g of geo) {
          raw.push({
            indicatorCode: ind.code,
            geographyCode: g.code,
            geographyName: g.name,
            ...(g.kind ? { geographyKind: g.kind } : {}),
            periodStart: q.period.start,
            periodEnd: q.period.end,
            value: g.value,
            base: g.nRecords,
            dataState: leastAdvancedState(g.states),
            ...(g.level ? { level: g.level } : {}),
          });
        }
      }
      // Small cells are hidden here, server-side, for every consumer (reports, AI payload): R-NF-15.
      const min = await minCellSize(db, q.projectId);
      const values = suppressValues(raw, min);
      const meta: IndicatorMeta[] = inds.map((i) => ({ code: i.code, label: i.name.fr, unit: i.unit?.fr }));
      // Data cut-off: when the aggregates last changed (deterministic for unchanged data), never "now".
      const [cut] = await rows<{ t: Date | null }>(db, sql`SELECT max(COALESCE(changed_at, computed_at)) AS t FROM indicator_runs WHERE project_id = ${q.projectId}::uuid`);
      return { indicators: meta, values, dataAsOf: (cut?.t ?? new Date(0)).toISOString(), batchIds: [] };
    },
  };

  const batches: ExportableBatchProvider = {
    getProjectExportableStates: (projectId) => getExportableStates(db, projectId),
    async getRows(q): Promise<ExportableRow[]> {
      const inds = await indicatorsOf(db, q.projectId, q.indicatorCodes);
      const out: ExportableRow[] = [];
      for (const ind of inds) {
        const unitRows: (ExportableRow & { level?: UnitLevel })[] = [];
        for (const g of await valuesFor(db, src, ind, q.period, q.states, q.unitCodes)) {
          if (g.code === "*" || !g.unitId) continue;
          unitRows.push({ indicatorCode: ind.code, unitCode: g.code, unitName: g.name, externalUnitId: null, periodStart: q.period.start, periodEnd: q.period.end, value: g.value, base: g.nRecords, dataState: leastAdvancedState(g.states), ...(g.level ? { level: g.level } : {}) });
        }
        // Small cells never leave the platform (R-NF-15): suppressed rows are skipped by every connector.
        const min = await minCellSize(db, q.projectId);
        for (const r of suppressSmallCells(unitRows, min, (x) => `${x.indicatorCode}|${x.level ?? ""}`)) {
          const { level: _level, ...row } = r;
          out.push(row);
        }
      }
      // DHIS2 organisation unit ids come from the geographic reference (R-GEO-1).
      const ids = [...new Set(out.map((r) => r.unitCode))];
      if (ids.length) {
        const ext = await rows<{ code: string; ext: string | null }>(
          db,
          sql`SELECT COALESCE(national_code, iom_code) AS code, dhis2_org_unit_id AS ext FROM admin_units WHERE COALESCE(national_code, iom_code) = ANY(${textArray(ids)})`,
        ).catch(() => []);
        const map = new Map(ext.map((e) => [e.code, e.ext]));
        for (const r of out) r.externalUnitId = map.get(r.unitCode) ?? null;
      }
      return out;
    },
  };

  const report: ReportDataProvider = {
    async getSeries(q): Promise<SeriesResult> {
      const siteId = q.siteCode ? await siteIdOf(db, src, q.siteCode) : null;
      const inds = await indicatorsOf(db, q.projectId, q.indicatorCodes);
      const series: SeriesResult["series"] = [];
      for (const code of q.indicatorCodes) {
        const ind = inds.find((i) => i.code === code);
        if (!ind) continue;
        const base = { src, indicator: ind, grain: "day" as const, from: q.period.start, to: q.period.end, states: q.states, groupBy: ["period" as const] };
        const r = q.siteCode ? (siteId ? await queryFacts(db, { ...base, level: "site", siteIds: [siteId] }) : null) : await queryFacts(db, { ...base, level: "country" });
        const points = (r?.rows ?? [])
          .filter((x) => x.period)
          .map((x) => ({ x: x.period as string, y: valueOf(ind, x) }))
          .sort((a, b) => (a.x < b.x ? -1 : a.x > b.x ? 1 : 0));
        series.push({ code, label: ind.name.fr, points });
      }
      return { series, dataAsOf: await dataAsOf(db, q.projectId) };
    },
    /** Alerts whose evaluation window overlaps the period; critical first, then by date (aggregates only). */
    async getAlerts(q): Promise<ReportAlert[]> {
      const list = await rows<{
        code: string;
        name: Record<string, string> | null;
        severity: string;
        status: string;
        target_name: string | null;
        value: string | null;
        baseline: string | null;
        change_pct: string | null;
        window_start: string;
        window_end: string;
        raised_at: Date | string;
      }>(
        db,
        sql`SELECT i.code, i.name, a.severity, a.status, a.target_name, a.value::text AS value, a.baseline::text AS baseline,
                   a.change_pct::text AS change_pct, a.window_start::text AS window_start, a.window_end::text AS window_end, a.raised_at
              FROM alerts a JOIN indicators i ON i.id = a.indicator_id
             WHERE a.project_id = ${q.projectId}::uuid AND a.window_start <= ${q.period.end}::date AND a.window_end >= ${q.period.start}::date
             ORDER BY CASE a.severity WHEN 'critical' THEN 0 ELSE 1 END, a.raised_at, a.id
             LIMIT 200`,
      );
      const num = (v: string | null) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
      return list.map((r) => ({
        indicatorCode: r.code,
        indicatorLabel: r.name?.[q.locale] ?? r.name?.fr ?? r.code,
        severity: r.severity === "critical" ? "critical" : "warning",
        status: r.status === "resolved" ? "resolved" : r.status === "acknowledged" ? "acknowledged" : "open",
        targetName: r.target_name,
        value: num(r.value),
        baseline: num(r.baseline),
        changePct: num(r.change_pct),
        windowStart: r.window_start,
        windowEnd: r.window_end,
        raisedAt: new Date(r.raised_at).toISOString(),
      }));
    },
    /** Active indicators of the project (placeholder catalogue of the Reports screen). */
    async listIndicators(q): Promise<IndicatorCatalogEntry[]> {
      const list = await rows<{ code: string; name: Record<string, string> | null; unit: Record<string, string> | null; kind: string }>(
        db,
        sql`SELECT code, name, unit, kind FROM indicators WHERE project_id = ${q.projectId}::uuid AND status = 'active' ORDER BY code`,
      );
      return list.map((r) => ({
        code: r.code,
        label: r.name?.[q.locale] ?? r.name?.fr ?? r.code,
        unit: r.unit?.[q.locale] ?? r.unit?.fr ?? null,
        kind: (["count", "sum", "ratio", "breakdown"].includes(r.kind) ? r.kind : "count") as IndicatorCatalogEntry["kind"],
      }));
    },
    async getBreakdown(q): Promise<BreakdownResult> {
      const [ind] = await indicatorsOf(db, q.projectId, [q.indicatorCode], true);
      if (!ind) return { label: q.indicatorCode, base: null, categories: [], dataAsOf: await dataAsOf(db, q.projectId) };
      const siteId = q.siteCode ? await siteIdOf(db, src, q.siteCode) : null;
      const scope = q.siteCode ? (siteId ? { level: "site" as const, siteIds: [siteId] } : null) : { level: "country" as const };
      const labels = choiceLabels(ind, "fr");
      if (!scope) return { label: ind.name.fr, base: null, categories: [], dataAsOf: await dataAsOf(db, q.projectId) };
      const base = { src, indicator: ind, grain: "day" as const, from: q.period.start, to: q.period.end, states: q.states, ...scope };
      const total = (await queryFacts(db, { ...base, groupBy: [] })).rows[0];
      const cats = await queryFacts(db, { ...base, groupBy: ["category"] });
      return {
        label: ind.name.fr,
        base: total && total.nRecords > 0 ? valueOf(ind, total) : null,
        categories: cats.rows.filter((r) => r.category && r.nRecords > 0).map((r) => ({ code: r.category as string, label: labels[r.category as string] ?? (r.category as string), value: r.value })),
        dataAsOf: await dataAsOf(db, q.projectId),
      };
    },
  };
  return { indicators, batches, report };
}

/** Called once at start-up by the process that renders reports and runs exports (the worker). */
export function registerAnalyticsProviders(db: Db): void {
  registerProviders(createAnalyticsProviders(db));
}
