import { eq, sql } from "drizzle-orm";
import { getExportableStates, projects, type Db } from "@mdp/db";
import type { DatasetState, FeedCollection } from "@mdp/shared";
import { sha256 } from "../crypto";
import { minCellSizeOf } from "../ai/service";
import { suppressSmallCells } from "../suppression";
import type { Row } from "./odata";

/**
 * Readers of the feed collections. They read the pre-computed aggregates (the same rows as the dashboards, ADR-0005)
 * restricted to the batches in the exportable states of the project, with the small cells of the project hidden
 * (R-NF-15). No submission and no personal field is ever read: only `indicator_aggregates`, the reference data and
 * the batch register.
 */

/** Only validated and published data leave the platform through the feed, whatever else the workflow lets out (ADR-0029). */
const FEED_STATES: readonly DatasetState[] = ["validated", "published"];
const BASE_CATEGORY = "__base__";
const MISSING_CATEGORY = "__missing__";

export interface FeedProject {
  id: string;
  code: string;
  countryId: string;
  states: DatasetState[];
  minCellSize: number;
  /** Breakdown indicators exposed as flows: indicator code -> role. Configuration `settings.feed.flows`. */
  flows: Record<string, "origin" | "destination" | "direction">;
}

export async function loadFeedProject(db: Db, projectId: string): Promise<FeedProject | null> {
  const [p] = await db.select({ id: projects.id, code: projects.code, countryId: projects.countryId, settings: projects.settings }).from(projects).where(eq(projects.id, projectId));
  if (!p) return null;
  const exportable = await getExportableStates(db, projectId);
  const raw = ((p.settings as { feed?: { flows?: unknown } } | null)?.feed?.flows ?? {}) as Record<string, unknown>;
  const flows: FeedProject["flows"] = {};
  for (const [code, role] of Object.entries(raw)) {
    if (role === "origin" || role === "destination" || role === "direction") flows[code] = role;
  }
  return {
    id: p.id,
    code: p.code,
    countryId: p.countryId,
    states: exportable.filter((s) => FEED_STATES.includes(s)),
    minCellSize: await minCellSizeOf(db, projectId),
    flows,
  };
}

export async function rowsOf<T = Record<string, unknown>>(db: Db, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}

const textArray = (values: readonly string[]) => (values.length ? sql`ARRAY[${sql.join(values.map((v) => sql`${v}::text`), sql`, `)}]::text[]` : sql`ARRAY[]::text[]`);

const pad = (n: number) => String(n).padStart(2, "0");
const isoDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parseDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
};

/** ISO week number of a UTC date. */
function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
}

export interface PeriodInfo {
  id: string;
  grain: string;
  start: string;
  end: string;
  label: string;
  year: number;
  month: number | null;
  week: number | null;
}

/** End date and label of a stored period (day, ISO week starting Monday, month). */
export function periodInfo(grain: string, start: string): PeriodInfo {
  const s = parseDate(start);
  if (grain === "week") {
    const end = new Date(s.getTime() + 6 * 86_400_000);
    const week = isoWeek(s);
    const thursday = new Date(s.getTime() + 3 * 86_400_000);
    return { id: `week:${start}`, grain, start, end: isoDate(end), label: `${thursday.getUTCFullYear()}-W${pad(week)}`, year: thursday.getUTCFullYear(), month: null, week };
  }
  if (grain === "month") {
    const end = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0));
    return { id: `month:${start}`, grain, start, end: isoDate(end), label: `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}`, year: s.getUTCFullYear(), month: s.getUTCMonth() + 1, week: null };
  }
  return { id: `day:${start}`, grain: "day", start, end: start, label: start, year: s.getUTCFullYear(), month: s.getUTCMonth() + 1, week: isoWeek(s) };
}

/** The least advanced of the states present, so that a figure mixing validated and published rows reads "validated". */
function leastAdvanced(states: readonly string[]): string {
  return states.includes("validated") ? "validated" : "published";
}

interface BatchRef {
  code: string;
  start: string | null;
  end: string | null;
  sha256: string | null;
}

async function exportableBatches(db: Db, p: FeedProject): Promise<BatchRef[]> {
  if (!p.states.length) return [];
  return rowsOf<BatchRef>(
    db,
    sql`SELECT code, period_start::text AS start, period_end::text AS "end", composition_sha256 AS sha256
          FROM datasets WHERE project_id = ${p.id}::uuid AND state = ANY(${textArray(p.states)}) ORDER BY code`,
  );
}

/** Batch codes and the digest of their frozen compositions for a period (traceability of every figure, ADR-0019). */
function batchTrace(batches: readonly BatchRef[], period: PeriodInfo): { codes: string; digest: string | null } {
  const hit = batches.filter((b) => b.start && b.end && b.start <= period.end && b.end >= period.start);
  const codes = hit.map((b) => b.code).sort();
  const shas = hit.map((b) => b.sha256).filter((s): s is string => Boolean(s)).sort();
  return { codes: codes.join(","), digest: shas.length ? sha256(shas.join("\n")) : null };
}

// ------------------------------------------------------------------ collections

export async function readIndicators(db: Db, p: FeedProject): Promise<Row[]> {
  const list = await rowsOf<{ code: string; name: Record<string, string> | null; unit: Record<string, string> | null; kind: string; display: { decimals?: number } | null; levels: string[] | null }>(
    db,
    sql`SELECT i.code, i.name, i.unit, i.kind, i.display,
               (SELECT array_agg(DISTINCT a.unit_level ORDER BY a.unit_level) FROM indicator_aggregates a
                 WHERE a.indicator_id = i.id AND a.state = ANY(${textArray(p.states)})) AS levels
          FROM indicators i WHERE i.project_id = ${p.id}::uuid AND i.status = 'active' ORDER BY i.code`,
  );
  return list.map((r) => ({
    Code: r.code,
    LabelFr: r.name?.fr ?? r.code,
    LabelEn: r.name?.en ?? r.name?.fr ?? r.code,
    UnitFr: r.unit?.fr ?? null,
    UnitEn: r.unit?.en ?? r.unit?.fr ?? null,
    Kind: r.kind,
    Levels: (r.levels ?? []).join(","),
    Decimals: typeof r.display?.decimals === "number" ? r.display.decimals : null,
  }));
}

export async function readPeriods(db: Db, p: FeedProject): Promise<Row[]> {
  const list = await rowsOf<{ grain: string; start: string }>(
    db,
    sql`SELECT DISTINCT a.grain, a.period_start::text AS start FROM indicator_aggregates a
         WHERE a.project_id = ${p.id}::uuid AND a.state = ANY(${textArray(p.states)}) ORDER BY a.grain, start`,
  );
  return list.map((r) => {
    const i = periodInfo(r.grain, r.start);
    return { Id: i.id, Grain: i.grain, PeriodStart: i.start, PeriodEnd: i.end, Label: i.label, Year: i.year, Month: i.month, Week: i.week };
  });
}

/**
 * The administrative units of the country, whatever the project: a public reference (national, IOM and DHIS2 codes,
 * names, hierarchy), needed by partners to join the aggregates. Sites, which are operational, are limited to the
 * project (readSites).
 */
export async function readUnits(db: Db, p: FeedProject): Promise<Row[]> {
  const list = await rowsOf<{ code: string; name: string; level: string; parent: string | null; national: string | null; iom: string | null; dhis2: string | null }>(
    db,
    sql`SELECT COALESCE(u.national_code, u.iom_code) AS code, u.name, u.level,
               COALESCE(pu.national_code, pu.iom_code) AS parent, u.national_code AS national, u.iom_code AS iom, u.dhis2_org_unit_id AS dhis2
          FROM admin_units u LEFT JOIN admin_units pu ON pu.id = u.parent_id
         WHERE u.country_id = ${p.countryId}::uuid AND u.status = 'active' AND COALESCE(u.national_code, u.iom_code) IS NOT NULL
         ORDER BY CASE u.level WHEN 'region' THEN 1 WHEN 'district' THEN 2 ELSE 3 END, code`,
  );
  return list.map((r) => ({ Code: r.code, Name: r.name, Level: r.level, ParentCode: r.parent, NationalCode: r.national, IomCode: r.iom, Dhis2OrgUnitId: r.dhis2 }));
}

export async function readSites(db: Db, p: FeedProject): Promise<Row[]> {
  const list = await rowsOf<{ code: string; name: string; type: string; unit: string | null; lat: number; lon: number; active: boolean; dhis2: string | null }>(
    db,
    sql`SELECT s.code, s.name, s.type, COALESCE(u.national_code, u.iom_code) AS unit, s.latitude AS lat, s.longitude AS lon, s.active, s.dhis2_org_unit_id AS dhis2
          FROM sites s LEFT JOIN admin_units u ON u.id = s.unit_id
         WHERE s.country_id = ${p.countryId}::uuid
           -- Only the sites this project publishes data for (SEC-05): a token of one project does not list the others'.
           AND EXISTS (SELECT 1 FROM indicator_aggregates a WHERE a.project_id = ${p.id}::uuid AND a.site_id = s.id AND a.state = ANY(${textArray(p.states)}))
         ORDER BY s.code`,
  );
  return list.map((r) => ({ Code: r.code, Name: r.name, Type: r.type, UnitCode: r.unit, Latitude: Number(r.lat), Longitude: Number(r.lon), Active: Boolean(r.active), Dhis2OrgUnitId: r.dhis2 }));
}

export async function readBatches(db: Db, p: FeedProject): Promise<Row[]> {
  if (!p.states.length) return [];
  const list = await rowsOf<{ code: string; name: string; state: string; start: string | null; end: string | null; frozen: string | Date | null; sha: string | null; n: number }>(
    db,
    sql`SELECT d.code, d.name, d.state, d.period_start::text AS start, d.period_end::text AS "end", d.frozen_at AS frozen, d.composition_sha256 AS sha,
               (SELECT count(*)::int FROM dataset_submissions ds WHERE ds.dataset_id = d.id) AS n
          FROM datasets d WHERE d.project_id = ${p.id}::uuid AND d.state = ANY(${textArray(p.states)}) ORDER BY d.code`,
  );
  return list.map((r) => ({
    Code: r.code,
    Name: r.name,
    State: r.state,
    PeriodStart: r.start,
    PeriodEnd: r.end,
    FrozenAt: r.frozen ? new Date(r.frozen).toISOString() : null,
    Sha256: r.sha,
    Records: Number(r.n),
  }));
}

interface AggRow {
  code: string;
  kind: string;
  scale: number | null;
  grain: string;
  start: string;
  level: string;
  unit: string | null;
  site: string | null;
  category: string;
  value: number | null;
  denominator: number | null;
  n: number;
  states: string[];
}

interface Cell {
  r: AggRow;
  value: number | null;
  base: number | null;
  suppressed?: boolean;
}

/**
 * Aggregate rows of the project in the exportable states, summed over those states, with ratios divided at read
 * time (the stored measures are additive). Small cells: a cell built on fewer records than the project's minimum is
 * hidden (value null, `Suppressed` true), with one secondary cell per group so that nothing can be derived from the
 * siblings; the categories of a breakdown whose base is small are hidden together, at country level too (as the
 * reports do); country totals themselves are never hidden (same rule as the screens and the reports).
 */
async function readAggregateCells(db: Db, p: FeedProject, onlyCodes: readonly string[] | null): Promise<Cell[]> {
  if (!p.states.length) return [];
  const raw = await rowsOf<AggRow>(
    db,
    sql`SELECT i.code, i.kind, (i.definition->>'scale')::float8 AS scale, a.grain, a.period_start::text AS start, a.unit_level AS level,
               COALESCE(u.national_code, u.iom_code) AS unit, s.code AS site, a.category,
               SUM(a.value)::float8 AS value, SUM(a.denominator)::float8 AS denominator, SUM(a.n_records)::int AS n,
               array_agg(DISTINCT a.state) AS states
          FROM indicator_aggregates a
          JOIN indicators i ON i.id = a.indicator_id
          LEFT JOIN admin_units u ON u.id = a.unit_id
          LEFT JOIN sites s ON s.id = a.site_id
         WHERE a.project_id = ${p.id}::uuid AND a.state = ANY(${textArray(p.states)}) AND i.status = 'active'
           ${onlyCodes ? sql`AND i.code = ANY(${textArray(onlyCodes)})` : sql``}
           AND (a.unit_level = 'country' OR a.unit_id IS NOT NULL OR a.site_id IS NOT NULL)
         GROUP BY i.code, i.kind, (i.definition->>'scale'), a.grain, a.period_start, a.unit_level, u.national_code, u.iom_code, s.code, a.category
         ORDER BY i.code, a.grain, a.period_start, a.unit_level, unit, site, a.category`,
  );
  const cells: Cell[] = raw
    .filter((r) => r.n > 0 && (r.level === "country" || r.unit || r.site))
    .map((r) => {
      let value: number | null = Number(r.value);
      if (r.kind === "ratio") value = r.denominator === null || Number(r.denominator) === 0 ? null : (Number(r.value) / Number(r.denominator)) * (r.scale ?? 1);
      return { r, value, base: Number(r.n) };
    });
  const min = p.minCellSize;
  if (!(min > 0)) return cells;
  // Breakdown bases: the base row of a breakdown below the threshold hides every category of that scope.
  const smallBases = new Set<string>();
  const scopeKey = (c: Cell) => [c.r.code, c.r.grain, c.r.start, c.r.level, c.r.unit ?? "", c.r.site ?? ""].join("|");
  for (const c of cells) if (c.r.kind === "breakdown" && c.r.category === BASE_CATEGORY && c.base !== null && c.base < min) smallBases.add(scopeKey(c));
  const out = suppressSmallCells(cells, min, (c) => (c.r.level === "country" ? null : [c.r.code, c.r.grain, c.r.start, c.r.level, c.r.category].join("|")));
  return out.map((c) => (c.r.kind === "breakdown" && smallBases.has(scopeKey(c)) ? { ...c, value: null, suppressed: true } : c));
}

function cellId(c: Cell): string {
  return [c.r.code, c.r.grain, c.r.start, c.r.level, c.r.unit ?? "", c.r.site ?? "", c.r.category].join("|");
}

export async function readAggregates(db: Db, p: FeedProject): Promise<Row[]> {
  const cells = await readAggregateCells(db, p, null);
  const batches = await exportableBatches(db, p);
  const traces = new Map<string, { codes: string; digest: string | null }>();
  const out: Row[] = [];
  for (const c of cells) {
    if (c.r.category === MISSING_CATEGORY) continue;
    const period = periodInfo(c.r.grain, c.r.start);
    let trace = traces.get(period.id);
    if (!trace) {
      trace = batchTrace(batches, period);
      traces.set(period.id, trace);
    }
    const hidden = Boolean(c.suppressed);
    out.push({
      Id: cellId(c),
      IndicatorCode: c.r.code,
      Grain: c.r.grain,
      PeriodId: period.id,
      PeriodStart: period.start,
      PeriodEnd: period.end,
      Level: c.r.level,
      UnitCode: c.r.unit,
      SiteCode: c.r.site,
      Category: c.r.category === BASE_CATEGORY || c.r.category === "" ? "*" : c.r.category,
      Value: hidden ? null : c.value,
      Denominator: hidden || c.r.kind !== "ratio" ? null : c.r.denominator === null ? null : Number(c.r.denominator),
      Records: hidden ? null : c.base,
      Suppressed: hidden,
      State: leastAdvanced(c.r.states),
      BatchCodes: trace.codes,
      BatchDigest: trace.digest,
    });
  }
  return out;
}

/** Origin, destination and direction breakdowns named by the project (`settings.feed.flows`), one row per category. */
export async function readFlows(db: Db, p: FeedProject): Promise<Row[]> {
  const codes = Object.keys(p.flows);
  if (!codes.length) return [];
  const labels = await rowsOf<{ code: string; display: { choiceLabels?: Record<string, { fr?: string; en?: string } | string> } | null }>(
    db,
    sql`SELECT code, display FROM indicators WHERE project_id = ${p.id}::uuid AND code = ANY(${textArray(codes)})`,
  );
  const labelOf = (code: string, category: string, locale: "fr" | "en"): string => {
    const raw = labels.find((l) => l.code === code)?.display?.choiceLabels?.[category];
    if (!raw) return category;
    return typeof raw === "string" ? raw : (raw[locale] ?? raw.fr ?? category);
  };
  const cells = await readAggregateCells(db, p, codes);
  const out: Row[] = [];
  for (const c of cells) {
    if (c.r.kind !== "breakdown" || c.r.category === BASE_CATEGORY || c.r.category === MISSING_CATEGORY) continue;
    const period = periodInfo(c.r.grain, c.r.start);
    const hidden = Boolean(c.suppressed);
    out.push({
      Id: cellId(c),
      IndicatorCode: c.r.code,
      Role: p.flows[c.r.code] as string,
      Grain: c.r.grain,
      PeriodId: period.id,
      PeriodStart: period.start,
      PeriodEnd: period.end,
      Level: c.r.level,
      UnitCode: c.r.unit,
      SiteCode: c.r.site,
      Category: c.r.category,
      CategoryLabelFr: labelOf(c.r.code, c.r.category, "fr"),
      CategoryLabelEn: labelOf(c.r.code, c.r.category, "en"),
      Value: hidden ? null : c.value,
      Records: hidden ? null : c.base,
      Suppressed: hidden,
      State: leastAdvanced(c.r.states),
    });
  }
  return out;
}

export async function readCollection(db: Db, p: FeedProject, collection: FeedCollection): Promise<Row[]> {
  switch (collection) {
    case "Indicators":
      return readIndicators(db, p);
    case "Periods":
      return readPeriods(db, p);
    case "Units":
      return readUnits(db, p);
    case "Sites":
      return readSites(db, p);
    case "Aggregates":
      return readAggregates(db, p);
    case "Flows":
      return readFlows(db, p);
    case "Batches":
      return readBatches(db, p);
  }
}

/**
 * Freshness of the exportable data of a project: the latest batch transition into an exportable state or the latest
 * change of the aggregates. Drives `Last-Modified`, `ETag` and the 60 s server cache. Never "now".
 */
/**
 * Fingerprint of everything that changes what the feed may show without changing the data (SEC-04): the small-cell
 * threshold, the exportable states and the configured flows. It is part of the ETag and of the server cache key, so a
 * stricter threshold is never answered with "304 Not Modified" nor served from the cache.
 */
export function feedPolicyOf(p: FeedProject): string {
  const flows = Object.entries(p.flows).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify({ min: p.minCellSize, states: [...p.states].sort(), flows });
}

export async function lastModifiedOf(db: Db, p: FeedProject): Promise<Date> {
  const [r] = await rowsOf<{ t: string | Date | null }>(
    db,
    sql`SELECT GREATEST(
            (SELECT max(state_changed_at) FROM datasets WHERE project_id = ${p.id}::uuid AND state = ANY(${textArray(p.states)})),
            (SELECT max(COALESCE(changed_at, computed_at)) FROM indicator_runs WHERE project_id = ${p.id}::uuid)
          ) AS t`,
  );
  const t = r?.t ? new Date(r.t) : new Date(0);
  // HTTP dates have a one second resolution: truncate so that ETag and If-Modified-Since agree.
  return new Date(Math.floor(t.getTime() / 1000) * 1000);
}
