import ExcelJS from "exceljs";
import PizZip from "pizzip";
import type { DatasetState } from "@mdp/shared";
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
