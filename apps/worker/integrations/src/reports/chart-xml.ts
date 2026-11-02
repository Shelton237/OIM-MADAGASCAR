import PizZip from "pizzip";
import type { ChartSpec } from "./charts";
import { OFFICE_LANG } from "./i18n";
import { FIXED_ZIP_DATE, normalizeZip } from "./zip";

/**
 * DrawingML chart parts written without any paid module (ECMA-376 part 1, §21.2): a chartSpace per chart with cached
 * values, an embedded workbook holding the same data (so "Edit data" works in Word), and the inline drawing that places
 * the chart in a run of the document. Element order follows the schema sequences, which Word enforces.
 */

export const NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
export const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
export const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
export const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
export const REL_CHART = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart";
export const REL_PACKAGE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package";
export const CT_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
export const CT_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Sheet of the embedded workbook the formulas of the chart point to. */
export const DATA_SHEET = "Sheet1";

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** Escapes text and attribute values; characters forbidden in XML 1.0 are dropped. */
export function xmlEscape(s: string): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 0 -> A, 25 -> Z, 26 -> AA. */
export function columnName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const num = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6));
const ref = (col: string, from: number, to?: number) => `${DATA_SHEET}!$${col}$${from}${to !== undefined && to !== from ? `:$${col}$${to}` : ""}`;
const solid = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
const NO_LINE = "<a:ln><a:noFill/></a:ln>";
const LANG = OFFICE_LANG;

function txPr(spec: ChartSpec, size: number, bold = false): string {
  return `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}"${bold ? ' b="1"' : ""}>${solid(spec.style.text)}</a:defRPr></a:pPr><a:endParaRPr lang="${LANG[spec.locale]}"/></a:p></c:txPr>`;
}

function strCache(values: string[]): string {
  return `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${xmlEscape(v)}</c:v></c:pt>`).join("")}</c:strCache>`;
}

function numCache(values: (number | null)[], format: string): string {
  const pts = values.map((v, i) => (v === null || !Number.isFinite(v) ? "" : `<c:pt idx="${i}"><c:v>${num(v)}</c:v></c:pt>`)).join("");
  return `<c:numCache><c:formatCode>${xmlEscape(format)}</c:formatCode><c:ptCount val="${values.length}"/>${pts}</c:numCache>`;
}

/** Series name, categories and values, with formulas pointing to the embedded sheet (column A = categories). */
function serData(spec: ChartSpec, i: number): { tx: string; cat: string; val: string } {
  const s = spec.series[i] as ChartSpec["series"][number];
  const col = columnName(i + 1);
  const last = spec.categories.length + 1;
  return {
    tx: `<c:tx><c:strRef><c:f>${ref(col, 1)}</c:f>${strCache([s.name])}</c:strRef></c:tx>`,
    cat: `<c:cat><c:strRef><c:f>${ref("A", 2, last)}</c:f>${strCache(spec.categories)}</c:strRef></c:cat>`,
    val: `<c:val><c:numRef><c:f>${ref(col, 2, last)}</c:f>${numCache(s.values, spec.numberFormat)}</c:numRef></c:val>`,
  };
}

function dLbls(spec: ChartSpec, o: { value?: boolean; percent?: boolean; pos?: string; leaderLines?: boolean; boxed?: boolean }): string {
  // Labels drawn on a slice get a background box, so they stay readable whatever the slice colour.
  const fill = o.boxed ? `${solid(spec.style.background)}<a:ln w="6350">${solid(spec.style.grid)}</a:ln>` : `<a:noFill/>${NO_LINE}`;
  return (
    `<c:dLbls><c:numFmt formatCode="${xmlEscape(spec.labelFormat ?? spec.numberFormat)}" sourceLinked="0"/><c:spPr>${fill}</c:spPr>${txPr(spec, 800)}` +
    `${o.pos ? `<c:dLblPos val="${o.pos}"/>` : ""}<c:showLegendKey val="0"/><c:showVal val="${o.value ? 1 : 0}"/><c:showCatName val="0"/>` +
    `<c:showSerName val="0"/><c:showPercent val="${o.percent ? 1 : 0}"/><c:showBubbleSize val="0"/>${o.leaderLines ? '<c:showLeaderLines val="1"/>' : ""}</c:dLbls>`
  );
}

const CAT_AX = 50010;
const VAL_AX = 50020;

function catAx(spec: ChartSpec, o: { pos: "b" | "l"; reverse: boolean; skip: number }): string {
  return (
    `<c:catAx><c:axId val="${CAT_AX}"/><c:scaling><c:orientation val="${o.reverse ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/>` +
    `<c:axPos val="${o.pos}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="nextTo"/><c:spPr><a:ln w="9525">${solid(spec.style.grid)}</a:ln></c:spPr>${txPr(spec, 800)}` +
    `<c:crossAx val="${VAL_AX}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>` +
    `${o.skip > 1 ? `<c:tickLblSkip val="${o.skip}"/><c:tickMarkSkip val="${o.skip}"/>` : ""}<c:noMultiLvlLbl val="0"/></c:catAx>`
  );
}

function valAx(spec: ChartSpec, o: { pos: "b" | "l"; hidden: boolean }): string {
  // Counts and shares start at zero, so bar lengths and line heights stay proportional.
  const nonNegative = spec.series.every((s) => s.values.every((v) => v === null || v >= 0));
  return (
    `<c:valAx><c:axId val="${VAL_AX}"/><c:scaling><c:orientation val="minMax"/>${nonNegative ? '<c:min val="0"/>' : ""}</c:scaling><c:delete val="${o.hidden ? 1 : 0}"/>` +
    `<c:axPos val="${o.pos}"/>${o.hidden ? "" : `<c:majorGridlines><c:spPr><a:ln w="9525">${solid(spec.style.grid)}</a:ln></c:spPr></c:majorGridlines>`}` +
    `<c:numFmt formatCode="${xmlEscape(spec.numberFormat)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="nextTo"/><c:spPr>${NO_LINE}</c:spPr>${txPr(spec, 800)}<c:crossAx val="${CAT_AX}"/><c:crosses val="autoZero"/>` +
    `<c:crossBetween val="between"/></c:valAx>`
  );
}

const color = (spec: ChartSpec, i: number) => spec.style.palette[i % spec.style.palette.length] as string;

function lineChart(spec: ChartSpec): string {
  const sers = spec.series
    .map((_, i) => {
      const d = serData(spec, i);
      return (
        `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${d.tx}<c:spPr><a:ln w="22225" cap="rnd">${solid(color(spec, i))}<a:round/></a:ln></c:spPr>` +
        `<c:marker><c:symbol val="none"/></c:marker>${d.cat}${d.val}<c:smooth val="0"/></c:ser>`
      );
    })
    .join("");
  const skip = Math.max(1, Math.ceil(spec.categories.length / 12));
  return (
    `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/><c:axId val="${CAT_AX}"/><c:axId val="${VAL_AX}"/></c:lineChart>` +
    catAx(spec, { pos: "b", reverse: false, skip }) +
    valAx(spec, { pos: "l", hidden: false })
  );
}

function barChart(spec: ChartSpec): string {
  // Horizontal bars, first category on top. One series: value labels at the end of the bars (no value axis needed).
  // Several series (for instance women and men by age group): stacked bars, labels inside the segments, legend.
  const stacked = spec.series.length > 1;
  const sers = spec.series
    .map((_, i) => {
      const d = serData(spec, i);
      return (
        `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${d.tx}<c:spPr>${solid(color(spec, i))}</c:spPr><c:invertIfNegative val="0"/>` +
        `${dLbls(spec, stacked ? { value: true, pos: "ctr" } : { value: true, pos: "outEnd" })}${d.cat}${d.val}</c:ser>`
      );
    })
    .join("");
  return (
    `<c:barChart><c:barDir val="bar"/><c:grouping val="${stacked ? "stacked" : "clustered"}"/><c:varyColors val="0"/>${sers}<c:gapWidth val="60"/>` +
    `${stacked ? '<c:overlap val="100"/>' : ""}<c:axId val="${CAT_AX}"/><c:axId val="${VAL_AX}"/></c:barChart>` +
    catAx(spec, { pos: "l", reverse: true, skip: 1 }) +
    valAx(spec, { pos: "b", hidden: true })
  );
}

function pieChart(spec: ChartSpec): string {
  const d = serData(spec, 0);
  const points = spec.categories
    .map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${solid(color(spec, i))}<a:ln w="12700">${solid(spec.style.background)}</a:ln></c:spPr></c:dPt>`)
    .join("");
  const donut = spec.kind === "donut";
  // Pie: labels outside the slices. Doughnut: no position is allowed, the labels sit on the ring in a box.
  const ser = `<c:ser><c:idx val="0"/><c:order val="0"/>${d.tx}${points}${dLbls(spec, donut ? { percent: true, boxed: true } : { percent: true, pos: "outEnd", leaderLines: true })}${d.cat}${d.val}</c:ser>`;
  return donut
    ? `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`
    : `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>`;
}

function title(spec: ChartSpec): string {
  if (!spec.title) return '<c:autoTitleDeleted val="1"/>';
  return (
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1100" b="1">${solid(spec.style.text)}</a:defRPr></a:pPr>` +
    `<a:r><a:rPr lang="${LANG[spec.locale]}" sz="1100" b="1">${solid(spec.style.text)}</a:rPr><a:t>${xmlEscape(spec.title)}</a:t></a:r></a:p></c:rich></c:tx>` +
    `<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
  );
}

export interface ChartSpaceOptions {
  /** Relationship id of the embedded workbook, null for none. */
  externalRelId?: string | null;
  /** No background fill: the chart shows what lies behind it (slides with their own background). */
  transparent?: boolean;
}

/** The chartSpace part (word/charts/chartN.xml, ppt/charts/chartN.xml). */
export function chartSpaceXml(spec: ChartSpec, options: string | null | ChartSpaceOptions = "rId1"): string {
  const o: ChartSpaceOptions = typeof options === "string" || options === null ? { externalRelId: options } : options;
  const externalRelId = o.externalRelId === undefined ? "rId1" : o.externalRelId;
  const plot = spec.kind === "line" ? lineChart(spec) : spec.kind === "bar" ? barChart(spec) : pieChart(spec);
  // A legend is useful when several series (lines, stacked bars) or several slices (pie) share the chart.
  const legend = spec.kind === "line" || spec.kind === "bar" ? (spec.series.length > 1 ? "b" : null) : "r";
  return (
    `${XML_DECL}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}">` +
    `<c:date1904 val="0"/><c:lang val="${LANG[spec.locale]}"/><c:roundedCorners val="0"/>` +
    `<c:chart>${title(spec)}<c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/>${NO_LINE}</c:spPr></c:plotArea>` +
    `${legend ? `<c:legend><c:legendPos val="${legend}"/><c:overlay val="0"/>${txPr(spec, 800)}</c:legend>` : ""}` +
    `<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr>${o.transparent ? "<a:noFill/>" : solid(spec.style.background)}${NO_LINE}</c:spPr>${txPr(spec, 900)}` +
    `${externalRelId ? `<c:externalData r:id="${externalRelId}"><c:autoUpdate val="0"/></c:externalData>` : ""}</c:chartSpace>`
  );
}

/** Relationships of a chart part: its embedded workbook. */
export function chartRelsXml(workbookTarget: string): string {
  return `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${REL_PACKAGE}" Target="${xmlEscape(workbookTarget)}"/></Relationships>`;
}

/**
 * Minimal workbook holding the data of a chart (inline strings, one sheet), canonical and deterministic. Column A holds
 * the categories, one column per series, row 1 the series names: the ranges the chart formulas point to.
 */
export function chartWorkbook(spec: ChartSpec): Buffer {
  const cell = (col: string, row: number, v: string | number | null) => {
    if (v === null || (typeof v === "number" && !Number.isFinite(v))) return "";
    const r = `${col}${row}`;
    return typeof v === "number" ? `<c r="${r}"><v>${num(v)}</v></c>` : `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
  };
  const rows: string[] = [];
  rows.push(`<row r="1">${cell("A", 1, spec.categoryLabel)}${spec.series.map((s, i) => cell(columnName(i + 1), 1, s.name)).join("")}</row>`);
  spec.categories.forEach((c, k) => {
    const r = k + 2;
    rows.push(`<row r="${r}">${cell("A", r, c)}${spec.series.map((s, i) => cell(columnName(i + 1), r, s.values[k] ?? null)).join("")}</row>`);
  });
  const SS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const zip = new PizZip();
  const add = (name: string, xml: string) => zip.file(name, xml, { date: FIXED_ZIP_DATE, createFolders: false });
  add(
    "[Content_Types].xml",
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  add("_rels/.rels", `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add("xl/workbook.xml", `${XML_DECL}<workbook xmlns="${SS}" xmlns:r="${NS_R}"><sheets><sheet name="${DATA_SHEET}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  add(
    "xl/_rels/workbook.xml.rels",
    `${XML_DECL}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  add(
    "xl/styles.xml",
    `${XML_DECL}<styleSheet xmlns="${SS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  );
  add("xl/worksheets/sheet1.xml", `${XML_DECL}<worksheet xmlns="${SS}"><sheetData>${rows.join("")}</sheetData></worksheet>`);
  return normalizeZip(zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
}

const EMU_PER_CM = 360_000;

/** Size of the drawing: bar charts grow with the number of bars. */
export function chartExtent(spec: ChartSpec): { cx: number; cy: number } {
  if (spec.kind === "line") return { cx: Math.round(15.5 * EMU_PER_CM), cy: Math.round(7.5 * EMU_PER_CM) };
  if (spec.kind === "bar") {
    const h = Math.min(16, Math.max(4.5, 1.6 + 0.75 * spec.categories.length + (spec.title ? 0.8 : 0)));
    return { cx: Math.round(15.5 * EMU_PER_CM), cy: Math.round(h * EMU_PER_CM) };
  }
  return { cx: Math.round(14 * EMU_PER_CM), cy: Math.round(8 * EMU_PER_CM) };
}

/** Inline drawing placed in a run (w:r) of the document, pointing to the chart part through `relId`. */
export function inlineChartDrawing(o: { relId: string; docPrId: number; name: string; descr: string; cx: number; cy: number }): string {
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${o.cx}" cy="${o.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${o.docPrId}" name="${xmlEscape(o.name)}" descr="${xmlEscape(o.descr)}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic xmlns:a="${NS_A}"><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" xmlns:r="${NS_R}" r:id="${o.relId}"/></a:graphicData></a:graphic>` +
    `</wp:inline></w:drawing>`
  );
}
