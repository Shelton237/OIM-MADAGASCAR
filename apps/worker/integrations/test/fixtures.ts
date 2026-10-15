import ExcelJS from "exceljs";
import PizZip from "pizzip";
import type { DatasetState } from "@mdp/shared";
import { pptxPackage, pptxTable, pptxTextBox, SLIDE_A4_PORTRAIT, type PptxParagraph } from "../src/reports/pptx-package";
import type {
  BreakdownResult,
  ExportableBatchProvider,
  ExportableRow,
  IndicatorCatalogEntry,
  IndicatorValue,
  IndicatorValueProvider,
  ReportAlert,
  ReportDataProvider,
  SeriesResult,
  ValuesResult,
} from "../src/providers";

/** Synthetic data only. */

export function makeDocx(paragraphs: string[]): Buffer {
  const body = paragraphs
    .map((t) => `<w:p><w:r><w:t xml:space="preserve">${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</w:t></w:r></w:p>`)
    .join("");
  const zip = new PizZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generate({ type: "nodebuffer" });
}

/**
 * Small synthetic deck shaped like a flow monitoring dashboard (ADR-0024), without any logo or third-party asset:
 * a cover ({period.label}, {report.title}), a key-figures slide ({ind.arrivals} / {ind.departures}, with a tag split
 * over three runs), one shape per chart (pie, bar, line), a site table with a repeated row and an alerts table.
 */
export function makePptx(opts: { extraSlides?: string[][]; cover?: PptxParagraph[] } = {}): Buffer {
  const W = SLIDE_A4_PORTRAIT.cx;
  const M = 400_000;
  const inner = W - 2 * M;
  const cover = [
    pptxTextBox({ id: 2, name: "Title", x: M, y: 1_500_000, cx: inner, cy: 900_000, paragraphs: opts.cover ?? [[{ text: "{report.title}", bold: true, size: 2400 }], "{project.name}"] }),
    pptxTextBox({ id: 3, name: "Period", x: M, y: 2_500_000, cx: inner, cy: 400_000, paragraphs: ["{period.label} ({period.start} - {period.end})"] }),
    pptxTextBox({ id: 4, name: "Notice", x: M, y: 3_000_000, cx: inner, cy: 400_000, paragraphs: ["{data.notice}"] }),
  ];
  const figures = [
    // A tag split over three runs, as PowerPoint does after an edit: docxtemplater must put it back together.
    pptxTextBox({ id: 2, name: "Arrivals", x: M, y: 1_000_000, cx: 3_000_000, cy: 800_000, paragraphs: [[{ text: "{ind.arr", bold: true }, { text: "ivals" }, { text: "}" }], "{ind.arrivals.label} (n = {ind.arrivals.n})"] }),
    pptxTextBox({ id: 3, name: "Departures", x: 3_800_000, y: 1_000_000, cx: 3_000_000, cy: 800_000, paragraphs: ["{ind.departures}", "{ind.departures.label}"] }),
    pptxTextBox({ id: 4, name: "Figure pie caption", x: M, y: 2_000_000, cx: 3_000_000, cy: 300_000, paragraphs: ["Figure {fig} - {ind.arrivals.label}"] }),
    pptxTextBox({ id: 5, name: "Pie", x: M, y: 2_300_000, cx: 3_000_000, cy: 2_000_000, paragraphs: ["{chart.pie.arrivals+departures}"] }),
    pptxTextBox({ id: 6, name: "Figure bar caption", x: 3_800_000, y: 2_000_000, cx: 3_000_000, cy: 300_000, paragraphs: ["Figure {fig} - origin"] }),
    pptxTextBox({ id: 7, name: "Bar", x: 3_800_000, y: 2_300_000, cx: 3_000_000, cy: 2_000_000, paragraphs: ["{chart.bar.arrivals}"] }),
    pptxTextBox({ id: 8, name: "Figure line caption", x: M, y: 4_500_000, cx: inner, cy: 300_000, paragraphs: ["Figure {fig} - daily flows"] }),
    pptxTextBox({ id: 9, name: "Line", x: M, y: 4_800_000, cx: inner, cy: 2_200_000, paragraphs: ["{chart.line.arrivals+departures}"] }),
    pptxTextBox({ id: 10, name: "Daily", x: M, y: 7_200_000, cx: inner, cy: 400_000, paragraphs: ["{ind.arrivals.perObservedDay} per observed day ({ind.arrivals.observedDays} days)"] }),
  ];
  const tables = [
    pptxTextBox({ id: 2, name: "Table caption", x: M, y: 1_000_000, cx: inner, cy: 300_000, paragraphs: ["Table {tab} - sites"] }),
    pptxTable({ id: 3, name: "Sites", x: M, y: 1_300_000, cx: inner, cy: 600_000, rows: [["Site", "Arrivals", "n"], ["{#site_table}{geo_name}", "{ind.arrivals}", "{ind.arrivals.n}{/site_table}"]] }),
    pptxTextBox({ id: 4, name: "Alerts caption", x: M, y: 2_200_000, cx: inner, cy: 300_000, paragraphs: ["Table {tab} - alerts ({alerts.count})"] }),
    pptxTable({ id: 5, name: "Alerts", x: M, y: 2_500_000, cx: inner, cy: 600_000, rows: [["Indicator", "Target", "Severity"], ["{#alerts}{alert_indicator}", "{alert_target}", "{alert_severity}{/alerts}"]] }),
    pptxTextBox({ id: 6, name: "Narrative", x: M, y: 3_400_000, cx: inner, cy: 800_000, paragraphs: ["{ai.summary}", "{ind.unknown}"] }),
  ];
  return pptxPackage([cover, figures, tables, ...(opts.extraSlides ?? [])], { locale: "fr", size: SLIDE_A4_PORTRAIT, title: "fixture" });
}

/** Text of every a:t of the slides, in slide order. */
export function pptxText(buf: Buffer): string {
  const zip = new PizZip(buf);
  return Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/slide(\d+)/.exec(a)![1]) - Number(/slide(\d+)/.exec(b)![1]))
    .map((n) => [...zip.file(n)!.asText().matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join("\n"))
    .join("\n");
}

export async function makeXlsx(rows: (string | number)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Annex");
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

export function docxText(buf: Buffer): string {
  const xml = new PizZip(buf).file("word/document.xml")!.asText();
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("\n");
}

export const PERIOD = { start: "2026-01-05", end: "2026-01-11", label: "2026-W02", type: "weekly" as const };

const GEOS = [
  { code: "MG-ANA", name: "Analamanga" },
  { code: "MG-ATS", name: "Atsimo-Andrefana" },
];

export function sampleValues(state: DatasetState = "validated"): IndicatorValue[] {
  const v = (indicatorCode: string, geographyCode: string, geographyName: string, value: number | null, dataState: DatasetState = state): IndicatorValue => ({
    indicatorCode,
    geographyCode,
    geographyName,
    periodStart: PERIOD.start,
    periodEnd: PERIOD.end,
    value,
    dataState,
    batchId: "batch-1",
  });
  return [
    v("arrivals", "*", "Total", 1234.5),
    ...GEOS.map((g, i) => v("arrivals", g.code, g.name, 600 + i * 34.5)),
    v("share_women", "*", "Total", 51.25),
    v("share_women", "MG-ANA", "Analamanga", 52),
  ];
}

/** Values with a second count (departures), monitoring sites and a ratio with its base, for the deck fixtures. */
export function dashboardValues(state: DatasetState = "validated"): IndicatorValue[] {
  const v = (indicatorCode: string, geographyCode: string, geographyName: string, value: number | null, extra: Partial<IndicatorValue> = {}): IndicatorValue => ({
    indicatorCode,
    geographyCode,
    geographyName,
    periodStart: PERIOD.start,
    periodEnd: PERIOD.end,
    value,
    dataState: state,
    batchId: "batch-1",
    ...extra,
  });
  return [
    v("arrivals", "*", "Total", 1200),
    v("arrivals", "SITE-A", "Port A", 700, { geographyKind: "site" }),
    v("arrivals", "SITE-B", "Port B", 500, { geographyKind: "site" }),
    v("departures", "*", "Total", 800),
    v("departures", "SITE-A", "Port A", 300, { geographyKind: "site" }),
    v("departures", "SITE-B", "Port B", 500, { geographyKind: "site" }),
    v("share_women", "*", "Total", 51.25, { base: 2000 }),
    // Small cell hidden by the provider: never a figure in the file.
    v("share_women", "SITE-B", "Port B", null, { geographyKind: "site", base: 4, suppressed: true }),
  ];
}

export class FakeIndicatorProvider implements IndicatorValueProvider {
  calls = 0;
  /** Values of other periods, by period start (previous period of the N-1 placeholders). */
  byPeriod: Record<string, IndicatorValue[]> = {};
  constructor(private readonly values: IndicatorValue[] = sampleValues()) {}
  async getValues(q: { states: DatasetState[]; indicatorCodes?: string[]; period?: { start: string } }): Promise<ValuesResult> {
    this.calls++;
    const values = (q.period && this.byPeriod[q.period.start]) || this.values;
    return {
      indicators: [
        { code: "arrivals", label: "Arrivals", unit: "persons" },
        { code: "departures", label: "Departures", unit: "persons" },
        { code: "share_women", label: "Share of women", unit: "%" },
      ],
      values: values.filter((v) => q.states.includes(v.dataState) && (!q.indicatorCodes || q.indicatorCodes.includes(v.indicatorCode))),
      dataAsOf: "2026-01-12T08:00:00.000Z",
      batchIds: ["batch-1"],
    };
  }
}

/** Daily series, alerts and indicator list for charts, alerts and the catalogue (synthetic). */
export class FakeReportProvider implements ReportDataProvider {
  alerts: ReportAlert[] = [
    {
      indicatorCode: "arrivals",
      indicatorLabel: "Arrivals",
      severity: "critical",
      status: "open",
      targetName: "Analamanga",
      value: 600,
      baseline: 400,
      changePct: 50,
      windowStart: PERIOD.start,
      windowEnd: PERIOD.end,
      raisedAt: "2026-01-11T10:00:00.000Z",
    },
  ];
  async getSeries(q: { indicatorCodes: string[] }): Promise<SeriesResult> {
    const days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-10", "2026-01-11"];
    return {
      series: q.indicatorCodes.map((code, k) => ({ code, label: code === "arrivals" ? "Arrivals" : code, points: days.map((x, i) => ({ x, y: 100 + 10 * i + k * 5 })) })),
      dataAsOf: "2026-01-12T08:00:00.000Z",
    };
  }
  async getBreakdown(): Promise<BreakdownResult> {
    return { label: "x", base: null, categories: [], dataAsOf: "2026-01-12T08:00:00.000Z" };
  }
  async getAlerts(): Promise<ReportAlert[]> {
    return this.alerts;
  }
  async listIndicators(): Promise<IndicatorCatalogEntry[]> {
    return [
      { code: "arrivals", label: "Arrivals", unit: "persons", kind: "count" },
      { code: "departures", label: "Departures", unit: "persons", kind: "count" },
      { code: "share_women", label: "Share of women", unit: "%", kind: "ratio" },
      { code: "origin", label: "Origin", unit: null, kind: "breakdown" },
    ];
  }
}

export class FakeBatchProvider implements ExportableBatchProvider {
  calls: { states: DatasetState[] }[] = [];
  constructor(
    public rows: ExportableRow[] = defaultRows(),
    public projectStates: DatasetState[] | null = null,
  ) {}
  async getProjectExportableStates(): Promise<DatasetState[] | null> {
    return this.projectStates;
  }
  async getRows(q: { states: DatasetState[]; unitCodes?: string[]; indicatorCodes?: string[] }): Promise<ExportableRow[]> {
    this.calls.push({ states: q.states });
    return this.rows.filter(
      (r) => q.states.includes(r.dataState) && (!q.unitCodes || q.unitCodes.includes(r.unitCode)) && (!q.indicatorCodes || q.indicatorCodes.includes(r.indicatorCode)),
    );
  }
}

export function defaultRows(): ExportableRow[] {
  const row = (indicatorCode: string, unitCode: string, unitName: string, value: number, dataState: DatasetState): ExportableRow => ({
    indicatorCode,
    unitCode,
    unitName,
    externalUnitId: null,
    periodStart: PERIOD.start,
    periodEnd: PERIOD.end,
    value,
    dataState,
    batchId: "batch-1",
  });
  return [
    row("arrivals", "MG-ANA", "Analamanga", 600, "validated"),
    row("arrivals", "MG-ATS", "Atsimo-Andrefana", 634.5, "published"),
    row("share_women", "MG-ANA", "Analamanga", 52, "validated"),
    row("arrivals", "MG-VAK", "Vakinankaratra", 12, "provisional"),
  ];
}
