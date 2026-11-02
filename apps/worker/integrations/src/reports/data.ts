import { DEFAULT_EXPORTABLE_STATES, type ReportParameters, type ReportPeriod } from "@mdp/shared";
import { sha256, stableStringify } from "../crypto";
import type { IndicatorCatalogEntry, IndicatorValue, ReportAlert, ValuesResult } from "../providers";
import type { ChartSpec } from "./charts";
import { INTL_NUMBER_LOCALE, reportMessages, type ReportLocale } from "./i18n";
import { FIG_MARKER, TAB_MARKER } from "./template";

/** Geography code used by providers for "the whole selected scope" (project or filter total). */
export const TOTAL_GEOGRAPHY = "*";

export interface DraftForRender {
  id: string;
  sectionKey: string;
  text: string;
  status: "pending" | "accepted" | "edited" | "rejected";
}

/** Composition of a batch whose records feed the figures (ADR-0019); mirrors CompositionRef of @mdp/db. */
export interface DatasetCompositionRef {
  datasetId: string;
  code: string;
  state: string;
  count: number;
  sha256: string;
  snapshotSha256: string | null;
  frozenAt: string | null;
}

export interface RenderInput {
  title: string;
  versionNo: number;
  project: { name: string; code: string };
  parameters: ReportParameters;
  result: ValuesResult;
  drafts: DraftForRender[];
  includePendingDrafts: boolean;
  /** Batches used, with the sha256 of their composition at generation time (traceability, ADR-0019). */
  datasets?: DatasetCompositionRef[];
  /** Values of the previous period (N-1), when the template refers to .prev, .delta or .delta_pct. */
  previous?: { period: ReportPeriod; result: ValuesResult } | null;
  /** Alerts of the period, when the template has an {#alerts} loop or {alerts.count}. */
  alerts?: ReportAlert[] | null;
  /**
   * Kind of each indicator (report provider catalogue). A count is its own reference population, so {ind.CODE.n}
   * falls back to the value of a count when the provider gives no `base`.
   */
  indicatorKinds?: Record<string, IndicatorCatalogEntry["kind"]>;
  /**
   * Daily series of the indicators whose {ind.CODE.perObservedDay} or {ind.CODE.observedDays} the template uses:
   * a day counts as observed when the series has a value for it.
   */
  dailySeries?: Record<string, { x: string; y: number | null }[]>;
}

export interface RenderModel {
  /** Flat map: tag name to value, or to an array of row objects for loops. */
  data: Record<string, unknown>;
  /** What the version records as "data state" (R-RP-8). */
  dataState: {
    states: string[];
    provisional: boolean;
    dataAsOf: string;
    batchIds: string[];
    valueCount: number;
    valuesSha256: string;
    /** Batches whose records feed the figures, ordered by code, with their composition sha256 (ADR-0019). */
    datasets: DatasetCompositionRef[];
  };
  usedDraftIds: string[];
  /** Tags that exist in the data (used to detect unknown placeholders in a template). */
  knownTags: Set<string>;
  /** Charts referenced by markers in `data` (see charts.ts); filled after the model is built. */
  charts: ChartSpec[];
  /** Language of the texts the platform writes in the file. */
  locale: ReportLocale;
}

export function formatNumber(value: number | null | undefined, locale: ReportLocale): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return reportMessages(locale).none;
  return new Intl.NumberFormat(INTL_NUMBER_LOCALE[locale], { maximumFractionDigits: 2 }).format(value);
}

/** Share of the total as a percentage with at most one decimal, or "-" when it cannot be computed. */
export function formatShare(value: number | null, total: number | null, locale: ReportLocale): string {
  if (value === null || total === null || !(total > 0)) return reportMessages(locale).none;
  return `${formatNumber(Math.round((value / total) * 1000) / 10, locale)} %`;
}

/** Signed number ("+1 234", "-56", "0"): changes from the previous period. */
export function formatSigned(value: number | null | undefined, locale: ReportLocale, maximumFractionDigits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return reportMessages(locale).none;
  return new Intl.NumberFormat(INTL_NUMBER_LOCALE[locale], { maximumFractionDigits, signDisplay: "exceptZero" }).format(value);
}

/** Signed percentage with one decimal ("+12,5 %" in French and Malagasy, "+12.5%" in English). */
export function formatSignedPercent(value: number | null | undefined, locale: ReportLocale): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return reportMessages(locale).none;
  return `${formatSigned(Math.round(value * 10) / 10, locale, 1)}${locale === "en" ? "%" : " %"}`;
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Calendar days of a period, both ends included (ISO dates); 0 when the dates are unusable. */
export function periodDays(period: { start: string; end: string }): number {
  const a = Date.parse(`${period.start}T00:00:00Z`);
  const b = Date.parse(`${period.end}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildRenderModel(input: RenderInput): RenderModel {
  const { parameters: p, result } = input;
  const L = reportMessages(p.locale);
  const data: Record<string, unknown> = {};
  const meta = new Map(result.indicators.map((i) => [i.code, i]));

  // Defence in depth: the provider must honour the state filter, the renderer enforces it again.
  const allowed = new Set<string>(p.states);
  const values = result.values.filter((v) => allowed.has(v.dataState));
  const sorted = [...values].sort(
    (a, b) =>
      cmp(a.indicatorCode, b.indicatorCode) ||
      cmp(a.geographyCode, b.geographyCode) ||
      cmp(a.periodStart, b.periodStart) ||
      cmp(a.periodEnd, b.periodEnd),
  );

  const byIndicator = new Map<string, IndicatorValue[]>();
  for (const v of sorted) {
    const list = byIndicator.get(v.indicatorCode) ?? [];
    list.push(v);
    byIndicator.set(v.indicatorCode, list);
  }

  // One row per monitoring site holding every indicator: {#site_table}{geo_name} {ind.entries}{/site_table}.
  const siteRows = new Map<string, Record<string, string | number>>();
  for (const [code, list] of byIndicator) {
    const m = meta.get(code);
    data[`ind.${code}.label`] = m?.label ?? code;
    data[`ind.${code}.unit`] = m?.unit ?? "";
    // Latest period slice present for this indicator.
    const latestStart = list.reduce((max, v) => (v.periodStart > max ? v.periodStart : max), "");
    const latest = list.filter((v) => v.periodStart === latestStart);
    for (const v of latest) data[`ind.${code}@${v.geographyCode}`] = formatNumber(v.value, p.locale);
    const total = latest.find((v) => v.geographyCode === TOTAL_GEOGRAPHY) ?? (latest.length === 1 ? latest[0] : undefined);
    if (total) {
      data[`ind.${code}`] = formatNumber(total.value, p.locale);
      data[`ind.${code}.raw`] = total.value ?? "";
    }
    const kindOf = (v: IndicatorValue) => v.geographyKind ?? "unit";
    const totalRaw = total?.value ?? null;
    // Reference population of a figure: the provider's base (ratios, shares), else the value itself for a count.
    const baseOf = (v: IndicatorValue): number | null =>
      typeof v.base === "number" && Number.isFinite(v.base) ? v.base : input.indicatorKinds?.[code] === "count" ? (v.value ?? null) : null;
    if (total) {
      const n = baseOf(total);
      data[`ind.${code}.n`] = formatNumber(n, p.locale);
      data[`ind.${code}.n.raw`] = n ?? "";
    }
    const rowOf = (v: IndicatorValue) => {
      const share = formatShare(v.value, totalRaw, p.locale);
      const n = baseOf(v);
      return {
        geo_code: v.geographyCode,
        geo_name: v.geographyName,
        value: formatNumber(v.value, p.locale),
        value_raw: v.value ?? "",
        state: v.dataState,
        share,
        // The share with its denominator ("38,2 % (sur 1 234)"): a percentage never travels alone.
        share_n: share === L.none || totalRaw === null ? share : L.shareOf(share, formatNumber(totalRaw, p.locale)),
        n: formatNumber(n, p.locale),
        n_raw: n ?? "",
      };
    };
    const rowsOf = (kind: "unit" | "site" | "category") => latest.filter((v) => v.geographyCode !== TOTAL_GEOGRAPHY && kindOf(v) === kind);
    data[`by_geo.${code}`] = rowsOf("unit").map(rowOf);
    data[`by_site.${code}`] = rowsOf("site").map(rowOf);
    // Categories of a breakdown: largest first, ties by code, so the order is stable.
    data[`by_cat.${code}`] = rowsOf("category")
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || cmp(a.geographyCode, b.geographyCode))
      .map(rowOf);
    for (const v of rowsOf("site")) {
      const row = siteRows.get(v.geographyCode) ?? { geo_code: v.geographyCode, geo_name: v.geographyName };
      row[`ind.${code}`] = formatNumber(v.value, p.locale);
      row[`ind.${code}.raw`] = v.value ?? "";
      row[`ind.${code}.n`] = formatNumber(baseOf(v), p.locale);
      siteRows.set(v.geographyCode, row);
    }
    data[`series.${code}`] = list
      .filter((v) => v.geographyCode === (total?.geographyCode ?? TOTAL_GEOGRAPHY))
      .map((v) => ({ period_start: v.periodStart, period_end: v.periodEnd, value: formatNumber(v.value, p.locale), value_raw: v.value ?? "" }));
  }
  data.site_table = [...siteRows.values()].sort((a, b) => cmp(String(a.geo_code), String(b.geo_code)));
  // Indicators known to the provider but without values still resolve their label.
  for (const m of result.indicators) {
    data[`ind.${m.code}.label`] ??= m.label;
    data[`ind.${m.code}.unit`] ??= m.unit ?? "";
  }

  // Daily averages: over the calendar days of the period, and over the days actually observed (days with a value in
  // the daily series), which is what a mission compares between points with different collection schedules.
  const days = periodDays(p.period);
  data["period.days"] = String(days);
  for (const [code, points] of Object.entries(input.dailySeries ?? {}).sort((a, b) => cmp(a[0], b[0]))) {
    const observed = points.filter((pt) => pt.y !== null && Number.isFinite(pt.y)).length;
    const raw = typeof data[`ind.${code}.raw`] === "number" ? (data[`ind.${code}.raw`] as number) : null;
    data[`ind.${code}.observedDays`] = String(observed);
    const perObserved = raw !== null && observed > 0 ? round1(raw / observed) : null;
    data[`ind.${code}.perObservedDay`] = formatNumber(perObserved, p.locale);
    data[`ind.${code}.perObservedDay.raw`] = perObserved ?? "";
    const perDay = raw !== null && days > 0 ? round1(raw / days) : null;
    data[`ind.${code}.perDay`] = formatNumber(perDay, p.locale);
    data[`ind.${code}.perDay.raw`] = perDay ?? "";
  }

  // Previous period (N-1): same states, same scope; the whole-scope value of each indicator.
  if (input.previous) {
    const prevTotals = wholeScopeTotals(input.previous.result, allowed);
    data["period.prev.label"] = input.previous.period.label;
    data["period.prev.start"] = input.previous.period.start;
    data["period.prev.end"] = input.previous.period.end;
    const codes = new Set<string>([...byIndicator.keys(), ...prevTotals.keys(), ...result.indicators.map((m) => m.code)]);
    for (const code of codes) {
      const cur = typeof data[`ind.${code}.raw`] === "number" ? (data[`ind.${code}.raw`] as number) : null;
      const prev = prevTotals.get(code) ?? null;
      data[`ind.${code}.prev`] = formatNumber(prev, p.locale);
      data[`ind.${code}.prev.raw`] = prev ?? "";
      const delta = cur !== null && prev !== null ? round6(cur - prev) : null;
      data[`ind.${code}.delta`] = formatSigned(delta, p.locale);
      data[`ind.${code}.delta.raw`] = delta ?? "";
      const pct = delta !== null && prev !== null && prev !== 0 ? round6((delta / Math.abs(prev)) * 100) : null;
      data[`ind.${code}.delta_pct`] = formatSignedPercent(pct, p.locale);
      data[`ind.${code}.delta_pct.raw`] = pct ?? "";
      // {ind.CODE.deltaPct} is the documented name; {ind.CODE.delta_pct} stays accepted.
      data[`ind.${code}.deltaPct`] = data[`ind.${code}.delta_pct`];
      data[`ind.${code}.deltaPct.raw`] = pct ?? "";
    }
  }

  // Alerts of the period ({#alerts} loop): aggregate levels only (unit or site names), never a person.
  if (input.alerts) {
    data.alerts = input.alerts.map((a) => ({
      alert_code: a.indicatorCode,
      alert_indicator: a.indicatorLabel,
      alert_target: a.targetName ?? L.none,
      alert_severity: L.severity[a.severity],
      alert_status: L.alertStatus[a.status],
      alert_value: formatNumber(a.value, p.locale),
      alert_value_raw: a.value ?? "",
      alert_baseline: formatNumber(a.baseline, p.locale),
      alert_change: formatSignedPercent(a.changePct, p.locale),
      alert_window: `${a.windowStart} - ${a.windowEnd}`,
      alert_raised: a.raisedAt.slice(0, 10),
    }));
    data["alerts.count"] = String(input.alerts.length);
  }

  const provisional = p.states.some((s) => !(DEFAULT_EXPORTABLE_STATES as readonly string[]).includes(s));
  data["project.name"] = input.project.name;
  data["project.code"] = input.project.code;
  data["period.label"] = p.period.label;
  data["period.start"] = p.period.start;
  data["period.end"] = p.period.end;
  data["geography.label"] = p.geographyCodes?.length ? [...p.geographyCodes].sort(cmp).join(", ") : "";
  data["report.title"] = input.title;
  data["report.version"] = String(input.versionNo);
  data["data.states"] = [...p.states].sort(cmp).join(", ");
  data["data.as_of"] = result.dataAsOf;
  data["data.notice"] = provisional ? L.notice : "";
  // Automatic numbering of figures and tables: markers replaced by 1, 2, 3... once the file is assembled (render.ts).
  data.fig = FIG_MARKER;
  data.tab = TAB_MARKER;

  // AI drafts: rejected never; pending only on explicit request; always carrying a draft mark (R-RP-4, R-RP-5).
  const usedDraftIds: string[] = [];
  const latestBySection = new Map<string, DraftForRender>();
  for (const d of input.drafts) latestBySection.set(d.sectionKey, d);
  for (const [key, d] of [...latestBySection].sort((a, b) => cmp(a[0], b[0]))) {
    if (d.status === "rejected") continue;
    if (d.status === "pending" && !input.includePendingDrafts) continue;
    const mark = d.status === "pending" ? L.draftPending : L.draftReviewed;
    data[`ai.${key}`] = `[${mark}] ${d.text}`;
    usedDraftIds.push(d.id);
  }

  const valuesSha256 = sha256(stableStringify(sorted));
  return {
    data,
    knownTags: new Set(Object.keys(data)),
    usedDraftIds,
    charts: [],
    locale: p.locale,
    dataState: {
      states: [...p.states].sort(cmp),
      provisional,
      dataAsOf: result.dataAsOf,
      batchIds: [...result.batchIds].sort(cmp),
      valueCount: sorted.length,
      valuesSha256,
      datasets: [...(input.datasets ?? [])].sort((a, b) => cmp(a.code, b.code) || cmp(a.datasetId, b.datasetId)),
    },
  };
}

/** Whole-scope value of each indicator in the latest period slice (the value behind {ind.CODE}). */
function wholeScopeTotals(result: ValuesResult, allowed: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  const byIndicator = new Map<string, IndicatorValue[]>();
  for (const v of result.values) {
    if (!allowed.has(v.dataState)) continue;
    const list = byIndicator.get(v.indicatorCode) ?? [];
    list.push(v);
    byIndicator.set(v.indicatorCode, list);
  }
  for (const [code, list] of byIndicator) {
    const latestStart = list.reduce((max, v) => (v.periodStart > max ? v.periodStart : max), "");
    const latest = list.filter((v) => v.periodStart === latestStart);
    const total = latest.find((v) => v.geographyCode === TOTAL_GEOGRAPHY) ?? (latest.length === 1 ? latest[0] : undefined);
    if (total && total.value !== null && Number.isFinite(total.value)) out.set(code, total.value);
  }
  return out;
}
