import ExcelJS from "exceljs";
import PizZip from "pizzip";
import type { DatasetState } from "@mdp/shared";
import type { ExportableBatchProvider, ExportableRow, IndicatorValue, IndicatorValueProvider, ValuesResult } from "../src/providers";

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
  constructor(private readonly values: IndicatorValue[] = sampleValues()) {}
  async getValues(q: { states: DatasetState[]; indicatorCodes?: string[] }): Promise<ValuesResult> {
    this.calls++;
    return {
      indicators: [
        { code: "arrivals", label: "Arrivals", unit: "persons" },
        { code: "share_women", label: "Share of women", unit: "%" },
      ],
      values: this.values.filter((v) => q.states.includes(v.dataState) && (!q.indicatorCodes || q.indicatorCodes.includes(v.indicatorCode))),
      dataAsOf: "2026-01-12T08:00:00.000Z",
      batchIds: ["batch-1"],
    };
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
