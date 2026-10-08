import { sql } from "drizzle-orm";
import { getExportableStates, type Db, type Executor } from "@mdp/db";
import type {
  ExportableBatchProvider,
  ExportableRow,
  IndicatorMeta,
  IndicatorValue,
  IndicatorValueProvider,
  ValuesResult,
} from "@mdp/integrations";
import { registerProviders } from "@mdp/integrations";
import type { DatasetState, UnitLevel } from "@mdp/shared";
import { choiceLabels } from "./contract";
import { queryFacts, valueOf } from "./facts";
import { sitesById } from "./geo";
import { findIndicator, type IndicatorRecord } from "./indicators";
import { PRODUCTION_SOURCE, rows, textArray, type SourceRelations } from "./source";

/**
 * Providers handed to backend-integrations (reports, DHIS2, flat-file exports): they read the same pre-aggregates as
 * the dashboards, so a report and a screen always agree. Rows only carry aggregates (R-NF-13, R-RP-7).
 */

const STATE_ORDER: DatasetState[] = ["ingested", "provisional", "under_review", "rejected", "validated", "published"];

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
}

async function valuesFor(db: Executor, src: SourceRelations, ind: IndicatorRecord, period: Period, states: DatasetState[], geographyCodes?: string[]): Promise<GeoRow[]> {
  const base = { src, indicator: ind, grain: "day" as const, from: period.start, to: period.end, states };
  const out: GeoRow[] = [];
  const wantsCountry = !geographyCodes || geographyCodes.includes("*");
  if (wantsCountry) {
    const r = await queryFacts(db, { ...base, level: "country", groupBy: [] });
    const row = r.rows[0];
    if (row && row.nRecords > 0) out.push({ code: "*", name: "*", value: valueOf(ind, row), states: row.states, unitId: null });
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
        if (u && row.nRecords > 0) out.push({ code: u.code, name: u.name, value: valueOf(ind, row), states: row.states, unitId: u.id });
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
    out.push({ code: s.code, name: s.name, value: valueOf(ind, row), states: row.states, unitId: null, kind: "site" });
  }
  return out;
}

/** The categories of a breakdown indicator at country level, plus its base ("*"), so that shares can be derived. */
async function categoryValues(db: Executor, src: SourceRelations, ind: IndicatorRecord, period: Period, states: DatasetState[]): Promise<GeoRow[]> {
  const base = { src, indicator: ind, grain: "day" as const, from: period.start, to: period.end, states, level: "country" as const };
  const labels = choiceLabels(ind, "fr");
  const out: GeoRow[] = [];
  const total = (await queryFacts(db, { ...base, groupBy: [] })).rows[0];
  if (total && total.nRecords > 0) out.push({ code: "*", name: "*", value: valueOf(ind, total), states: total.states, unitId: null });
  const cats = await queryFacts(db, { ...base, groupBy: ["category"] });
  for (const row of cats.rows) {
    if (!row.category || row.nRecords <= 0) continue;
    out.push({ code: row.category, name: labels[row.category] ?? row.category, value: valueOf(ind, row), states: row.states, unitId: null, kind: "category" });
  }
  return out;
}

export function createAnalyticsProviders(db: Db, src: SourceRelations = PRODUCTION_SOURCE): { indicators: IndicatorValueProvider; batches: ExportableBatchProvider } {
  const indicators: IndicatorValueProvider = {
    async getValues(q): Promise<ValuesResult> {
      const inds = await indicatorsOf(db, q.projectId, q.indicatorCodes, true);
      const values: IndicatorValue[] = [];
      for (const ind of inds) {
        const geo =
          ind.kind === "breakdown"
            ? await categoryValues(db, src, ind, q.period, q.states)
            : [
                ...(await valuesFor(db, src, ind, q.period, q.states, q.geographyCodes)),
                ...(await siteValues(db, src, ind, q.period, q.states, q.geographyCodes ? q.geographyCodes.filter((c) => c !== "*") : undefined)),
              ];
        for (const g of geo) {
          values.push({
            indicatorCode: ind.code,
            geographyCode: g.code,
            geographyName: g.name,
            ...(g.kind ? { geographyKind: g.kind } : {}),
            periodStart: q.period.start,
            periodEnd: q.period.end,
            value: g.value,
            dataState: leastAdvancedState(g.states),
          });
        }
      }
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
        for (const g of await valuesFor(db, src, ind, q.period, q.states, q.unitCodes)) {
          if (g.code === "*" || !g.unitId) continue;
          out.push({ indicatorCode: ind.code, unitCode: g.code, unitName: g.name, externalUnitId: null, periodStart: q.period.start, periodEnd: q.period.end, value: g.value, dataState: leastAdvancedState(g.states) });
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
  return { indicators, batches };
}

/** Called once at start-up by the process that renders reports and runs exports (the worker). */
export function registerAnalyticsProviders(db: Db): void {
  registerProviders(createAnalyticsProviders(db));
}
