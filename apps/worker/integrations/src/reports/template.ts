import Docxtemplater from "docxtemplater";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import type { ReportFormat } from "@mdp/shared";
import { fail } from "../errors";
import { assertZipWithinLimits } from "../zip-limits";
import { isOoxml, isOoxmlOf } from "./zip";

/**
 * Placeholder grammar (R-RP-1). Placeholders are single-brace tags with a flat dotted name, identical in DOCX,
 * PPTX (text boxes and tables of the slides) and XLSX templates:
 *
 *   {ind.CODE}            formatted value of indicator CODE for the whole selected scope
 *   {ind.CODE.label}      indicator label            {ind.CODE.unit}   unit
 *   {ind.CODE.n}          reference population of the figure (provider base, or the count itself); also .n.raw
 *   {ind.CODE.perObservedDay} {ind.CODE.observedDays} {ind.CODE.perDay}   daily average over the days with data,
 *                         number of those days, average over the calendar days ({period.days}); each with .raw
 *   {ind.CODE@GEO}        value of CODE for geography GEO
 *   {#by_geo.CODE}...{/by_geo.CODE}   loop over geographies; inside: {geo_code} {geo_name} {value} {state}
 *   {#by_site.CODE}...{/by_site.CODE}  same for monitoring sites; {#by_cat.CODE}...{/by_cat.CODE} for the categories of a
 *                         breakdown indicator (also {share}); {#site_table} one row per site, with {ind.CODE} and {ind.CODE.raw}
 *   {#series.CODE}...{/series.CODE}   loop over period slices; inside: {period_start} {period_end} {value}
 *   {project.name} {project.code} {period.label} {period.start} {period.end} {geography.label}
 *   {report.title} {report.version} {data.states} {data.as_of} {data.notice}
 *   {ai.KEY}              AI narrative draft for section KEY, always inserted with a draft mark
 *   {ind.CODE.prev} {ind.CODE.delta} {ind.CODE.deltaPct}    previous period (N-1), absolute and relative change
 *                         (each also with .raw); {period.prev.label} {period.prev.start} {period.prev.end}
 *   {#alerts}...{/alerts} threshold alerts of the period; inside: {alert_indicator} {alert_target} {alert_severity}
 *                         {alert_status} {alert_value} {alert_baseline} {alert_change} {alert_window}; {alerts.count}
 *   {chart.line.CODE} {chart.bar.CODE} {chart.pie.CODE} {chart.donut.CODE}   native charts (grammar in charts.ts)
 *   {fig} {tab}           automatic numbering of figures and tables, in reading order (1, 2, 3...)
 *
 * Inside by_geo, by_site, by_cat and site_table rows: {share_n} (share with its denominator), {n} and {n_raw}.
 * In XLSX a row holding {by_geo.CODE[].field} (or {series.CODE[].field}, {alerts[].field}) is repeated once per element.
 */

export type PlaceholderKind = "value" | "loop" | "meta" | "narrative" | "chart" | "other";
export interface Placeholder {
  name: string;
  kind: PlaceholderKind;
}

const META = /^(project\.(name|code)|period\.(label|start|end|days)|period\.prev\.(label|start|end)|geography\.label|report\.(title|version)|data\.(states|as_of|notice)|alerts\.count|fig|tab)$/;

/** Markers written for {fig} and {tab} by the renderer, replaced by consecutive numbers once the file is assembled. */
export const FIG_MARKER = "__MDP_FIG__";
export const TAB_MARKER = "__MDP_TAB__";

/** Fields available inside the loops (by_geo, series, alerts, report_sections...): known, not placeholders of their own. */
export const LOOP_FIELDS = new Set([
  "geo_code",
  "geo_name",
  "value",
  "value_raw",
  "state",
  "share",
  "share_n",
  "n",
  "n_raw",
  "period_start",
  "period_end",
  "section_no",
  "section_title",
  "paragraphs",
  "para",
  "figures",
  "figure_caption",
  "figure_chart",
  "figure_lines",
  "line_label",
  "line_value",
  "alert_code",
  "alert_indicator",
  "alert_target",
  "alert_severity",
  "alert_status",
  "alert_value",
  "alert_value_raw",
  "alert_baseline",
  "alert_change",
  "alert_window",
  "alert_raised",
]);

export function classifyTag(name: string): PlaceholderKind {
  if (name.startsWith("ai.")) return "narrative";
  if (name.startsWith("chart.")) return "chart";
  if (/^(by_geo|by_site|by_cat|series)\./.test(name) || name === "site_table" || name === "report_sections" || name === "alerts") return "loop";
  if (name.startsWith("ind.")) return "value";
  if (META.test(name)) return "meta";
  return "other";
}

/** Resolves a tag by its full flat name, looking through the loop scopes from the innermost out. */
export function flatParser(tag: string) {
  const name = tag.trim();
  return {
    get(scope: unknown, context?: { scopeList?: unknown[] }): unknown {
      const list = context?.scopeList?.length ? context.scopeList : [scope];
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        if (s && typeof s === "object" && name in (s as Record<string, unknown>)) return (s as Record<string, unknown>)[name];
      }
      return undefined;
    },
  };
}

interface ParsedPart {
  type?: string;
  value?: string;
  module?: string;
  subparsed?: ParsedPart[];
}

/** Names of the placeholders of a parsed part list (loops included, with what they contain). */
function collectParsedTags(parts: readonly ParsedPart[], out: Set<string>): void {
  for (const part of parts) {
    if (part.type === "placeholder" && part.value) out.add(part.value.trim());
    if (part.subparsed) collectParsedTags(part.subparsed, out);
  }
}

function collectTagNames(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    out.add(k);
    collectTagNames(v, out);
  }
}

/** Parses a template and lists its named fields. Throws a 422 error when the file is unusable. */
export async function inspectTemplate(format: ReportFormat, buf: Buffer): Promise<Placeholder[]> {
  // Archive-bomb guard before any parser decompresses the file: entry count and inflated size are capped.
  assertZipWithinLimits(buf);
  if (!isOoxml(buf)) throw fail("invalid_template", "validation_failed", "The file is not a valid Office document");
  const names = new Set<string>();
  if (format === "docx" || format === "pptx") {
    // docxtemplater reads the slides of a presentation like the body of a document (a:t runs, a:tr table rows).
    if (!isOoxmlOf(buf, format)) throw fail("invalid_template", "validation_failed", `The file is not a valid ${format === "docx" ? "Word" : "PowerPoint"} document`);
    let doc: Docxtemplater;
    try {
      doc = new Docxtemplater(new PizZip(buf), { parser: flatParser, paragraphLoop: true, linebreaks: true });
    } catch (err) {
      throw fail("invalid_template", "validation_failed", "The template contains malformed placeholders", describeDocxError(err));
    }
    if (format === "docx") {
      const tags = (doc as unknown as { getTags(): unknown }).getTags() as Record<string, { tags?: unknown }>;
      for (const part of Object.values(tags)) collectTagNames(part?.tags ?? part, names);
    } else {
      // Docxtemplater.getTags() only knows the parts of a Word document: for slides, the placeholders are read from
      // the parsed parts of every templated file (the inspect module of docxtemplater would need lodash).
      const compiled = (doc as unknown as { compiled: Record<string, { postparsed?: ParsedPart[] }> }).compiled;
      for (const file of Object.values(compiled)) collectParsedTags(file.postparsed ?? [], names);
    }
  } else {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
    } catch {
      throw fail("invalid_template", "validation_failed", "The file is not a valid Excel workbook");
    }
    wb.eachSheet((ws) =>
      ws.eachRow((row) =>
        row.eachCell((cell) => {
          const text = cellText(cell.value);
          if (text === null) return;
          for (const m of text.matchAll(TAG_RE)) names.add(normaliseXlsxTag(m[1] as string));
        }),
      ),
    );
  }
  return [...names].sort().map((name) => ({ name, kind: classifyTag(name) }));
}

/** Indicator codes a template refers to ({ind.CODE}, {ind.CODE@GEO}, {ind.CODE.label}, loops), sorted. */
export function indicatorCodesOf(placeholders: readonly Placeholder[]): string[] {
  const codes = new Set<string>();
  for (const p of placeholders) {
    const m = /^(?:ind|by_geo|by_site|by_cat|series)\.([^.@]+)/.exec(p.name);
    if (m) codes.add(m[1] as string);
    const chart = /^chart\.[a-z]+\.(?:(?:by_geo|by_site|by_cat)\.)?([a-z0-9_+]+)/.exec(p.name);
    if (chart) for (const c of (chart[1] as string).split("+")) if (c) codes.add(c);
  }
  return [...codes].sort();
}

/** Indicators whose daily averages are used ({ind.CODE.perObservedDay}, {ind.CODE.observedDays}); daily series are fetched for them. */
export function observedDayCodesOf(placeholders: readonly Placeholder[]): string[] {
  const codes = new Set<string>();
  for (const p of placeholders) {
    const m = /^ind\.([^.@]+)\.(?:perObservedDay|observedDays)(?:\.raw)?$/.exec(p.name);
    if (m) codes.add(m[1] as string);
  }
  return [...codes].sort();
}

/** Indicators whose previous-period value is used ({ind.CODE.prev}, {ind.CODE.delta}, {ind.CODE.deltaPct} or its alias delta_pct). */
export function previousPeriodCodesOf(placeholders: readonly Placeholder[]): string[] {
  const codes = new Set<string>();
  for (const p of placeholders) {
    const m = /^ind\.([^.@]+)\.(?:prev|delta|delta_pct|deltaPct)(?:\.raw)?$/.exec(p.name);
    if (m) codes.add(m[1] as string);
  }
  return [...codes].sort();
}

function describeDocxError(err: unknown): unknown {
  const e = err as { properties?: { errors?: { properties?: { explanation?: string } }[] } };
  const list = e.properties?.errors;
  return list ? list.slice(0, 10).map((x) => x.properties?.explanation ?? "invalid placeholder") : undefined;
}

export const TAG_RE = /\{([^{}]+)\}/g;

/** "by_geo.CODE[].geo_name" and "ind.CODE" -> the loop tag, resolved against the data scope. */
export function normaliseXlsxTag(tag: string): string {
  return tag.trim().replace(/\[\]\..*$/, "");
}

export function cellText(v: ExcelJS.CellValue): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "richText" in v) return v.richText.map((r) => r.text).join("");
  return null;
}
