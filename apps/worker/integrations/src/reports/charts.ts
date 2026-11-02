import { z } from "zod";
import type { ReportParameters } from "@mdp/shared";
import type { SeriesResult } from "../providers";
import { formatNumber, TOTAL_GEOGRAPHY } from "./data";
import { INTL_DATE_LOCALE, reportMessages, type ReportLocale } from "./i18n";

/**
 * Native charts of the generated documents (R-RP-2). A chart placeholder is a plain tag of the template grammar:
 *
 *   {chart.line.CODE}                 daily series of an indicator over the period (whole scope)
 *   {chart.line.CODE1+CODE2}          several indicators on the same chart (up to 6)
 *   {chart.line.CODE@SITE}            the same for one monitoring site (site code)
 *   {chart.bar.CODE}                  horizontal bars: categories of a breakdown indicator, else one bar per monitoring
 *                                     site, else one bar per administrative unit
 *   {chart.bar.by_geo.CODE}           explicit source: by_geo (units), by_site (sites) or by_cat (categories)
 *   {chart.bar.CODE1+CODE2}           stacked bars, one series per indicator over the same categories (women and men
 *                                     by age group); without categories, one bar per indicator (its total)
 *   {chart.pie.CODE} {chart.donut.CODE}   shares (same sources as bars; the eight largest, the rest grouped)
 *   {chart.pie.CODE1+CODE2+CODE3}     one slice per indicator (entries, exits, in transit), from their totals
 *
 * The tag is replaced in Word by a DrawingML chart part (chart-docx.ts) with its data embedded as a small workbook, so
 * the chart stays editable in Word ("Edit data"); in Excel by a note pointing to a data sheet (exceljs cannot write
 * charts). This module only resolves the data: it never reads the clock, so generation stays deterministic.
 */

export const CHART_KINDS = ["line", "bar", "pie", "donut"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];
export type ChartSource = "auto" | "by_geo" | "by_site" | "by_cat";

export interface ChartRef {
  tag: string;
  kind: ChartKind;
  source: ChartSource;
  codes: string[];
  site?: string;
}

const MAX_BARS = 15;
const MAX_SLICES = 8;
const CHART_RE = /^chart\.(line|bar|pie|donut)\.(?:(by_geo|by_site|by_cat)\.)?([a-z][a-z0-9_]*(?:\+[a-z][a-z0-9_]*)*)(?:@([A-Za-z0-9_.:-]+))?$/;
export const MAX_LINE_SERIES = 6;

/** Parses a chart tag; `reason` says why a tag that starts with "chart." is not a valid chart. */
export function parseChartTag(name: string): { ok: true; ref: ChartRef } | { ok: false; reason: string } {
  const m = CHART_RE.exec(name.trim());
  if (!m) return { ok: false, reason: "syntax" };
  const kind = m[1] as ChartKind;
  const source = (m[2] ?? "auto") as ChartSource;
  const codes = (m[3] as string).split("+");
  const site = m[4];
  if (kind === "line") {
    if (m[2]) return { ok: false, reason: "line_source" };
    if (codes.length > MAX_LINE_SERIES) return { ok: false, reason: "too_many_series" };
    if (new Set(codes).size !== codes.length) return { ok: false, reason: "duplicate_series" };
    return { ok: true, ref: { tag: name, kind, source: "auto", codes, ...(site ? { site } : {}) } };
  }
  if (site) return { ok: false, reason: "site_not_supported" };
  if (codes.length > (kind === "bar" ? MAX_LINE_SERIES : MAX_SLICES)) return { ok: false, reason: "too_many_series" };
  if (new Set(codes).size !== codes.length) return { ok: false, reason: "duplicate_series" };
  return { ok: true, ref: { tag: name, kind, source, codes } };
}

// ------------------------------------------------------------------------------------------------ style

const hex = z
  .string()
  .regex(/^#?[0-9a-fA-F]{6}$/, "Expected a colour like 0033A0")
  .transform((v) => v.replace(/^#/, "").toUpperCase());

/** `projects.settings.reports.charts`: colours of the charts of a project. Every key is optional. */
export const chartStyleSchema = z
  .object({
    /** Series colours in order (lines, bars, slices). */
    palette: z.array(hex).min(1).max(12),
    /** Axis labels, legend and titles. */
    text: hex,
    /** Gridlines and axis lines. */
    grid: hex,
    /** Chart background and the border between pie slices. */
    background: hex,
  })
  .partial()
  .strict();

export interface ChartStyle {
  palette: string[];
  text: string;
  grid: string;
  background: string;
}

/** Defaults: blue of the IOM charter first, then contrasted colours; documented in docs/api/integrations.md. */
export const DEFAULT_CHART_STYLE: ChartStyle = {
  palette: ["0033A0", "418FDE", "00A3AD", "F2A900", "D22630", "5C2D91", "3A913F", "7A7A7A"],
  text: "404040",
  grid: "D9D9D9",
  background: "FFFFFF",
};

/** Chart style of a project (settings.reports.charts), defaults for every missing or invalid key. */
export function readChartStyle(settings: unknown): ChartStyle {
  const raw = (settings as { reports?: { charts?: unknown } } | null)?.reports?.charts;
  if (!raw) return { ...DEFAULT_CHART_STYLE, palette: [...DEFAULT_CHART_STYLE.palette] };
  const parsed = chartStyleSchema.safeParse(raw);
  const s = parsed.success ? parsed.data : {};
  return {
    palette: s.palette ?? [...DEFAULT_CHART_STYLE.palette],
    text: s.text ?? DEFAULT_CHART_STYLE.text,
    grid: s.grid ?? DEFAULT_CHART_STYLE.grid,
    background: s.background ?? DEFAULT_CHART_STYLE.background,
  };
}

// ------------------------------------------------------------------------------------------------ specification

/** Everything needed to write one chart; produced from the data, consumed by chart-xml.ts and the Excel data sheets. */
export interface ChartSpec {
  kind: ChartKind;
  title: string | null;
  /** Text alternative written in the drawing (accessibility) and the data sheet. */
  alt: string;
  categoryLabel: string;
  categories: string[];
  series: { name: string; values: (number | null)[] }[];
  /** OOXML number format of the values (axis, data labels of bars, embedded data). */
  numberFormat: string;
  /** Format of the data labels when it differs (pie and doughnut: the percentage of each slice). */
  labelFormat?: string;
  locale: ReportLocale;
  style: ChartStyle;
}

export const CHART_MARKER_RE = /__MDP_CHART_(\d+)__/g;
export const chartMarker = (index: number) => `__MDP_CHART_${index}__`;

/** Collects the charts of one generation; the marker is the text value of the tag, replaced by the chart afterwards. */
export class ChartRegistry {
  constructor(readonly specs: ChartSpec[] = []) {}
  add(spec: ChartSpec): string {
    this.specs.push(spec);
    return chartMarker(this.specs.length - 1);
  }
}

/**
 * Number formats carry the locale of the report (LCID prefix: 40C French, 809 English UK), so a French report shows
 * "13 203" and an English one "13,203" whatever the language of the Office installation that opens it. Office has no
 * LCID for Malagasy: Malagasy reports use the French one, the convention of the administration (see INTL_NUMBER_LOCALE).
 */
const LCID: Record<ReportLocale, string> = { fr: "[$-40C]", en: "[$-809]", mg: "[$-40C]" };
const allIntegers = (values: (number | null)[]) => values.every((v) => v === null || Number.isInteger(v));
export const countFormat = (values: (number | null)[], locale: ReportLocale) => `${LCID[locale]}${allIntegers(values) ? "#,##0" : "#,##0.0"}`;
/** Values that already are percentages (38 = 38 %): the sign is literal text, nothing is multiplied. */
export const literalPercentFormat = (locale: ReportLocale, decimals: number) =>
  `${LCID[locale]}${decimals > 0 ? `0.${"0".repeat(decimals)}` : "0"}${locale === "en" ? '"%"' : '" %"'}`;
/** Share computed by the chart (pie labels): the format multiplies by 100. */
export const sharePercentFormat = (locale: ReportLocale) => `${LCID[locale]}${locale === "en" ? "0%" : "0\\ %"}`;

/** Short date of a category axis: 02/03 (French, Malagasy) or 2 Mar (English); the year is added when the series spans years. */
export function axisDates(isoDates: string[], locale: ReportLocale): string[] {
  const years = new Set(isoDates.map((d) => d.slice(0, 4)));
  const fmt = new Intl.DateTimeFormat(INTL_DATE_LOCALE[locale], {
    day: locale === "en" ? "numeric" : "2-digit",
    month: locale === "en" ? "short" : "2-digit",
    ...(years.size > 1 ? { year: "2-digit" as const } : {}),
    timeZone: "UTC",
  });
  return isoDates.map((d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? fmt.format(new Date(`${d}T00:00:00Z`)) : d));
}

function altOf(title: string | null, categories: string[], series: ChartSpec["series"], locale: ReportLocale): string {
  const L = reportMessages(locale);
  const head = title ? `${title}. ` : "";
  if (series.length === 1) {
    const s = series[0] as ChartSpec["series"][number];
    const parts = categories.slice(0, 12).map((c, i) => L.labelValue(c, formatNumber(s.values[i], locale)));
    return `${head}${parts.join(", ")}${categories.length > 12 ? ", ..." : ""}`.slice(0, 1000);
  }
  // Several series (time series): the total of each over the period.
  const totals = series.map((s) => L.labelValue(s.name, formatNumber(s.values.reduce<number>((a, v) => a + (v ?? 0), 0), locale)));
  const range = categories.length ? ` (${categories[0]} - ${categories[categories.length - 1]})` : "";
  return `${head}${totals.join(", ")}${range}`.slice(0, 1000);
}

/** Line chart from daily series ({x: ISO date, y}); null when there is no point at all. */
export function lineSpec(
  series: { label: string; points: { x: string; y: number | null }[] }[],
  opts: { title: string | null; locale: ReportLocale; style: ChartStyle },
): ChartSpec | null {
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort();
  if (!xs.length) return null;
  const index = new Map(xs.map((x, i) => [x, i]));
  const out = series.map((s) => {
    const values: (number | null)[] = xs.map(() => null);
    for (const p of s.points) {
      const i = index.get(p.x);
      if (i !== undefined && p.y !== null && Number.isFinite(p.y)) values[i] = p.y;
    }
    return { name: s.label, values };
  });
  const categories = axisDates(xs, opts.locale);
  return {
    kind: "line",
    title: opts.title,
    alt: altOf(opts.title, categories, out, opts.locale),
    categoryLabel: reportMessages(opts.locale).chartDate,
    categories,
    series: out,
    numberFormat: countFormat(out.flatMap((s) => s.values), opts.locale),
    locale: opts.locale,
    style: opts.style,
  };
}

/** Bar, pie or doughnut chart from labelled values; null when nothing is left to draw. */
export function categorySpec(
  kind: Exclude<ChartKind, "line">,
  items: { label: string; value: number }[],
  opts: { title: string | null; seriesName: string; locale: ReportLocale; style: ChartStyle; format?: string; keepOrder?: boolean },
): ChartSpec | null {
  const L = reportMessages(opts.locale);
  let list = items.filter((x) => Number.isFinite(x.value));
  if (!opts.keepOrder) list = [...list].sort((a, b) => b.value - a.value || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  if (kind === "bar") list = list.slice(0, MAX_BARS);
  else {
    list = list.filter((x) => x.value > 0);
    if (list.length > MAX_SLICES) {
      const head = list.slice(0, MAX_SLICES - 1);
      const rest = list.slice(MAX_SLICES - 1).reduce((a, x) => a + x.value, 0);
      list = [...head, { label: L.chartOther, value: rest }];
    }
  }
  if (!list.length) return null;
  const categories = list.map((x) => x.label);
  const series = [{ name: opts.seriesName, values: list.map((x) => x.value) }];
  return {
    kind,
    title: opts.title,
    alt: altOf(opts.title, categories, series, opts.locale),
    categoryLabel: L.chartCategory,
    categories,
    series,
    numberFormat: opts.format ?? countFormat(series[0]!.values, opts.locale),
    ...(kind === "bar" ? {} : { labelFormat: sharePercentFormat(opts.locale) }),
    locale: opts.locale,
    style: opts.style,
  };
}

/**
 * Several indicators on one chart. Bars whose indicators all have rows (categories, sites or units): stacked bars,
 * one series per indicator over the union of the categories, in the order of the first indicator. Otherwise (plain
 * counts such as entries, exits and transit): one bar or one slice per indicator from its whole-scope total.
 */
export function multiIndicatorSpec(
  kind: Exclude<ChartKind, "line">,
  codes: string[],
  source: ChartSource,
  data: Record<string, unknown>,
  titleOf: (code: string) => string,
  opts: { locale: ReportLocale; style: ChartStyle },
): ChartSpec | null {
  const L = reportMessages(opts.locale);
  const rowsByCode = codes.map((c) => sourceRows(data, source, c));
  if (kind === "bar" && rowsByCode.every((r) => r.length > 0)) {
    const categories: string[] = [];
    for (const rows of rowsByCode) for (const r of rows) if (!categories.includes(r.label)) categories.push(r.label);
    const series = codes.map((c, i) => ({
      name: titleOf(c),
      values: categories.map((cat) => rowsByCode[i]!.find((r) => r.label === cat)?.value ?? null),
    }));
    return {
      kind,
      title: null,
      alt: altOf(null, categories, series, opts.locale),
      categoryLabel: L.chartCategory,
      categories,
      series,
      numberFormat: countFormat(series.flatMap((s) => s.values), opts.locale),
      locale: opts.locale,
      style: opts.style,
    };
  }
  const items = codes
    .map((c) => ({ label: titleOf(c), value: data[`ind.${c}.raw`] }))
    .filter((x): x is { label: string; value: number } => typeof x.value === "number" && Number.isFinite(x.value));
  return categorySpec(kind, items, { title: null, seriesName: L.chartTotals, locale: opts.locale, style: opts.style, keepOrder: true });
}

type LoopRow = { geo_name?: unknown; value_raw?: unknown; geo_code?: unknown };

/** Rows of the render model loops for a chart source; `auto` = categories, else sites, else units. */
function sourceRows(data: Record<string, unknown>, source: ChartSource, code: string): { label: string; value: number }[] {
  const pick = (name: string) => ((data[`${name}.${code}`] as LoopRow[] | undefined) ?? []).filter((r) => typeof r.value_raw === "number" && r.geo_code !== TOTAL_GEOGRAPHY);
  const order: string[] = source === "auto" ? ["by_cat", "by_site", "by_geo"] : [source];
  for (const name of order) {
    const rows = pick(name);
    if (rows.length) return rows.map((r) => ({ label: String(r.geo_name ?? r.geo_code ?? ""), value: r.value_raw as number }));
  }
  return [];
}

export interface TemplateChartInput {
  /** Chart tags of the template (placeholder names starting with "chart."). */
  tags: string[];
  data: Record<string, unknown>;
  parameters: ReportParameters;
  style: ChartStyle;
  registry: ChartRegistry;
  /** Daily series of the line charts (report data provider). */
  series: (codes: string[], site?: string) => Promise<SeriesResult>;
}

/**
 * Resolves the chart tags of a template: each valid tag gets a marker value (or the "no data" text), an invalid one
 * stays without value (reported as a placeholder without data). Returns the tags that were resolved.
 */
export async function resolveTemplateCharts(input: TemplateChartInput): Promise<string[]> {
  const locale = input.parameters.locale;
  const L = reportMessages(locale);
  const resolved: string[] = [];
  for (const tag of [...new Set(input.tags)].sort()) {
    const parsed = parseChartTag(tag);
    if (!parsed.ok) continue;
    const ref = parsed.ref;
    const titleOf = (code: string) => {
      const label = input.data[`ind.${code}.label`];
      return typeof label === "string" && label ? label : code;
    };
    let spec: ChartSpec | null;
    try {
      if (ref.kind === "line") {
        const r = await input.series(ref.codes, ref.site);
        const byCode = new Map(r.series.map((s) => [s.code, s]));
        const ordered = ref.codes.map((c) => byCode.get(c) ?? { code: c, label: titleOf(c), points: [] });
        spec = lineSpec(
          ordered.map((s) => ({ label: s.label || titleOf(s.code), points: s.points })),
          { title: ordered.length === 1 ? titleOf(ref.codes[0] as string) : null, locale, style: input.style },
        );
      } else if (ref.codes.length > 1) {
        spec = multiIndicatorSpec(ref.kind, ref.codes, ref.source, input.data, titleOf, { locale, style: input.style });
      } else {
        const code = ref.codes[0] as string;
        spec = categorySpec(ref.kind, sourceRows(input.data, ref.source, code), { title: titleOf(code), seriesName: titleOf(code), locale, style: input.style });
      }
    } catch {
      // The chart cannot be built (series unavailable, unexpected data): the figures are written as a small table.
      input.data[tag] = chartFallbackText(input.data, ref, locale);
      resolved.push(tag);
      continue;
    }
    input.data[tag] = spec ? input.registry.add(spec) : L.chartNoData;
    resolved.push(tag);
  }
  return resolved;
}

/**
 * Text table written in place of a chart that could not be built: one "label : value" line per category, or per period
 * slice of each series of a line chart (render model loops `series.CODE`). Lines are separated by line breaks
 * (docxtemplater `linebreaks`), so the figures stay readable.
 */
export function chartFallbackText(data: Record<string, unknown>, ref: { kind: string; codes: string[]; source?: ChartSource }, locale: ReportLocale): string {
  const L = reportMessages(locale);
  const lines: string[] = [];
  if (ref.kind === "line") {
    for (const code of ref.codes) {
      const label = typeof data[`ind.${code}.label`] === "string" ? (data[`ind.${code}.label`] as string) : code;
      const rows = (data[`series.${code}`] as { period_start?: unknown; value_raw?: unknown }[] | undefined) ?? [];
      for (const r of rows) {
        if (typeof r.value_raw === "number") lines.push(L.labelValue(`${label} ${String(r.period_start ?? "")}`.trim(), formatNumber(r.value_raw, locale)));
      }
    }
  } else if (ref.codes.length > 1) {
    for (const code of ref.codes) {
      const label = typeof data[`ind.${code}.label`] === "string" ? (data[`ind.${code}.label`] as string) : code;
      const raw = data[`ind.${code}.raw`];
      if (typeof raw === "number") lines.push(L.labelValue(label, formatNumber(raw, locale)));
    }
  } else {
    const code = ref.codes[0] as string;
    for (const r of sourceRows(data, (ref.source ?? "auto") as ChartSource, code)) lines.push(L.labelValue(r.label, formatNumber(r.value, locale)));
  }
  return lines.length ? lines.join("\n") : L.chartNoData;
}
