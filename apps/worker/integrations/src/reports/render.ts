import Docxtemplater from "docxtemplater";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import type { ReportFormat } from "@mdp/shared";
import { fail } from "../errors";
import { embedCharts } from "./chart-docx";
import { embedChartsPptx, numberFiguresAndTables, slideOrder, stampDraftPptx } from "./chart-pptx";
import { CHART_MARKER_RE, type ChartSpec } from "./charts";
import type { RenderModel } from "./data";
import { OFFICE_LANG, reportMessages, toReportLocale } from "./i18n";
import { cellText, FIG_MARKER, flatParser, normaliseXlsxTag, TAB_MARKER, TAG_RE } from "./template";
import { FIXED_ZIP_DATE, normalizeZip } from "./zip";

/**
 * Deterministic document assembly (R-RP-3). Inputs: the template bytes and a render model computed from the data.
 * Nothing here reads the clock, random values or the environment, and the archive is rewritten canonically, so
 * the same inputs always give the same bytes. A language model never produces the file: AI text only enters as a
 * string value of an `ai.KEY` placeholder, after human review.
 */

export interface RenderOutput {
  file: Buffer;
  /** Placeholders of the template without data (rendered empty). */
  missing: string[];
}

export async function renderDocument(format: ReportFormat, template: Buffer, model: RenderModel): Promise<RenderOutput> {
  if (format === "docx") return renderDocx(template, model);
  if (format === "pptx") return renderPptx(template, model);
  return renderXlsx(template, model);
}

/** Fills the text of a Word or PowerPoint package with docxtemplater; the caller then adds the charts. */
function fillWithDocxtemplater(template: Buffer, model: RenderModel): { zip: PizZip; missing: Set<string> } {
  const missing = new Set<string>();
  let doc: Docxtemplater;
  try {
    doc = new Docxtemplater(new PizZip(template), {
      parser: flatParser,
      paragraphLoop: true,
      linebreaks: true,
      nullGetter(part: { value?: string }) {
        if (part.value) missing.add(part.value);
        return "";
      },
    });
    doc.render(model.data);
  } catch (err) {
    throw fail("render_failed", "validation_failed", "The template could not be filled", (err as Error).message);
  }
  return { zip: doc.getZip() as unknown as PizZip, missing };
}

/** Fixed core properties date so no generation time leaks into the file. */
function fixCoreProperties(zip: PizZip): void {
  const core = zip.file("docProps/core.xml");
  if (!core) return;
  const fixed = FIXED_ZIP_DATE.toISOString().replace(/\.\d{3}Z$/, "Z");
  zip.file("docProps/core.xml", core.asText().replace(/(<dcterms:(?:created|modified)[^>]*>)[^<]*(<\/dcterms:(?:created|modified)>)/g, `$1${fixed}$2`));
}

export function renderDocx(template: Buffer, model: RenderModel): RenderOutput {
  const { zip, missing } = fillWithDocxtemplater(template, model);
  // Native Word charts: the markers written by the {chart.*} tags become DrawingML chart parts (chart-docx.ts).
  if (model.charts?.length) embedCharts(zip, model.charts);
  // {fig} and {tab}: consecutive numbers in reading order of the body.
  numberFiguresAndTables(zip, ["word/document.xml"]);
  fixCoreProperties(zip);
  const out = zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
  return { file: normalizeZip(out), missing: [...missing].sort() };
}

/**
 * PowerPoint (ADR-0024): same tags in the text boxes and tables of the slides, the same charts as native chart
 * frames in place of the shapes that carry a chart tag, figures and tables numbered in slide order, and a draft
 * stamp on every slide when the figures include provisional data.
 */
export function renderPptx(template: Buffer, model: RenderModel): RenderOutput {
  const { zip, missing } = fillWithDocxtemplater(template, model);
  // Chart frames in place of the shapes carrying a marker; stray markers are removed even without any chart.
  embedChartsPptx(zip, model.charts ?? []);
  numberFiguresAndTables(zip, slideOrder(zip));
  if (model.dataState.provisional) {
    const locale = toReportLocale(model.locale);
    stampDraftPptx(zip, reportMessages(locale).draftStamp, OFFICE_LANG[locale]);
  }
  fixCoreProperties(zip);
  const out = zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
  return { file: normalizeZip(out), missing: [...missing].sort() };
}

type Row = Record<string, string | number>;

export async function renderXlsx(template: Buffer, model: RenderModel): Promise<RenderOutput> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template as unknown as ArrayBuffer);
  const missing = new Set<string>();
  // exceljs cannot write charts: a chart tag points to a data sheet added at the end of the workbook.
  const chartSheets = new Map<number, string>();
  const chartNote = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const m = /^__MDP_CHART_(\d+)__$/.exec(value);
    if (!m) return value.replace(CHART_MARKER_RE, "");
    const index = Number(m[1]);
    const spec = model.charts?.[index];
    if (!spec) return "";
    let name = chartSheets.get(index);
    if (!name) {
      name = uniqueSheetName(wb, reportMessages(spec.locale).chartSheet(chartSheets.size + 1));
      chartSheets.set(index, name);
    }
    return reportMessages(spec.locale).chartSheetNote(name);
  };
  // {fig} and {tab}: numbered in the order the cells are visited (sheet, row, column).
  const counters = { fig: 0, tab: 0 };
  const numbered = (value: unknown): unknown => {
    if (value === FIG_MARKER) return ++counters.fig;
    if (value === TAB_MARKER) return ++counters.tab;
    return value;
  };
  const scalar = (tag: string): unknown => {
    if (tag in model.data && !Array.isArray(model.data[tag])) return numbered(chartNote(model.data[tag]));
    missing.add(tag);
    return "";
  };

  for (const ws of wb.worksheets) {
    // 1. Repeating rows, bottom-up so that row numbers above stay valid.
    const loopRows: { index: number; tag: string }[] = [];
    ws.eachRow((row, index) => {
      row.eachCell((cell) => {
        const text = cellText(cell.value);
        const m = text ? /\{((?:(?:by_geo|by_site|by_cat|series)\.[^{}[\]]+)|site_table|alerts)\[\]\.[^{}]+\}/.exec(text) : null;
        if (m && !loopRows.some((r) => r.index === index)) loopRows.push({ index, tag: m[1] as string });
      });
    });
    for (const { index, tag } of loopRows.sort((a, b) => b.index - a.index)) {
      const items = (model.data[tag] as Row[] | undefined) ?? [];
      if (!(tag in model.data)) missing.add(tag);
      const templateRow = ws.getRow(index);
      const cells = new Map<number, string>();
      templateRow.eachCell((cell, col) => {
        const t = cellText(cell.value);
        if (t !== null) cells.set(col, t);
      });
      if (items.length === 0) {
        ws.spliceRows(index, 1);
        continue;
      }
      if (items.length > 1) ws.duplicateRow(index, items.length - 1, true);
      items.forEach((item, i) => {
        const row = ws.getRow(index + i);
        for (const [col, text] of cells) {
          const fieldOf = (raw: string) => /\[\]\.(.+)$/.exec(raw)?.[1]?.trim();
          const whole = /^\{([^{}]+)\}$/.exec(text.trim());
          const wholeField = whole ? fieldOf(whole[1] as string) : undefined;
          if (wholeField && typeof item[wholeField] === "number") {
            row.getCell(col).value = item[wholeField] as number;
            continue;
          }
          row.getCell(col).value = text.replace(TAG_RE, (_m, raw: string) => {
            const field = fieldOf(raw);
            return field ? String(item[field] ?? "") : String(scalar(raw.trim()));
          });
        }
      });
    }
    // 2. Scalar cells.
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        const text = cellText(cell.value);
        if (text === null || !text.includes("{")) return;
        const whole = /^{([^{}]+)}$/.exec(text.trim());
        const single = whole ? scalar(normaliseXlsxTag(whole[1] as string)) : undefined;
        cell.value = typeof single === "number" ? single : text.replace(TAG_RE, (_m, raw: string) => String(scalar(normaliseXlsxTag(raw))));
      }),
    );
  }

  for (const [index, name] of chartSheets) addChartSheet(wb, name, model.charts[index] as ChartSpec);

  wb.created = FIXED_ZIP_DATE;
  wb.modified = FIXED_ZIP_DATE;
  const out = (await wb.xlsx.writeBuffer()) as unknown as Buffer;
  return { file: normalizeZip(Buffer.from(out)), missing: [...missing].sort() };
}

/** Sheet names: 31 characters, no []:*?/\\, unique in the workbook. */
function uniqueSheetName(wb: ExcelJS.Workbook, wanted: string): string {
  const base = wanted.replace(/[[\]:*?/\\]/g, " ").slice(0, 31).trim() || "Chart";
  let name = base;
  for (let i = 2; wb.getWorksheet(name); i++) name = `${base.slice(0, 27)} (${i})`;
  return name;
}

/** Data of one chart: title, then a table (categories and one numeric column per series) ready for an Excel chart. */
function addChartSheet(wb: ExcelJS.Workbook, name: string, spec: ChartSpec): void {
  const ws = wb.addWorksheet(name);
  ws.getCell("A1").value = spec.title ?? name;
  ws.getCell("A1").font = { bold: true, size: 12 };
  ws.getCell("A2").value = spec.alt;
  const header = ws.getRow(4);
  header.getCell(1).value = spec.categoryLabel;
  spec.series.forEach((s, i) => (header.getCell(i + 2).value = s.name));
  header.font = { bold: true };
  spec.categories.forEach((c, k) => {
    const row = ws.getRow(5 + k);
    row.getCell(1).value = c;
    spec.series.forEach((s, i) => {
      const v = s.values[k];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        const cell = row.getCell(i + 2);
        cell.value = v;
        cell.numFmt = spec.numberFormat;
      }
    });
  });
  ws.columns = [{ width: 32 }, ...spec.series.map(() => ({ width: 18 }))];
}
