import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_MAX_ROWS,
  exportMaxRows,
  flatFileConfigSchema,
  flatFileConnector,
  toXlsx,
  XLSX_MAX_DATA_ROWS,
  type FlatRow,
} from "../src/export/connectors/flatfile";

const row = (i: number): FlatRow => ({ element: "E1", org_unit: "OU", unit_code: `MG${i}`, indicator: "observed", period: "202603", value: i });

describe("flat file export", () => {
  it("reads the row cap from EXPORT_MAX_ROWS, never above the Excel limit", () => {
    expect(exportMaxRows("csv", {})).toBe(DEFAULT_EXPORT_MAX_ROWS);
    expect(exportMaxRows("csv", { EXPORT_MAX_ROWS: "10" })).toBe(10);
    expect(exportMaxRows("csv", { EXPORT_MAX_ROWS: "abc" })).toBe(DEFAULT_EXPORT_MAX_ROWS);
    expect(exportMaxRows("csv", { EXPORT_MAX_ROWS: "-5" })).toBe(DEFAULT_EXPORT_MAX_ROWS);
    expect(exportMaxRows("csv", { EXPORT_MAX_ROWS: "5000000" })).toBe(5_000_000);
    expect(exportMaxRows("xlsx", { EXPORT_MAX_ROWS: "5000000" })).toBe(XLSX_MAX_DATA_ROWS);
  });

  it("streams a readable, byte-stable workbook", async () => {
    const rows = [row(1), row(2), { ...row(3), unit_code: "=cmd" }];
    const a = await toXlsx(rows);
    const b = await toXlsx(rows);
    expect(a.equals(b)).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(a as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("export");
    expect(ws?.getRow(1).values).toEqual([undefined, "element", "org_unit", "unit_code", "indicator", "period", "value"]);
    expect(ws?.getRow(3).getCell(6).value).toBe(2);
    expect(ws?.rowCount).toBe(4);
  });

  it("refuses a file above the cap without building it", async () => {
    const previous = process.env.EXPORT_MAX_ROWS;
    process.env.EXPORT_MAX_ROWS = "2";
    try {
      const config = flatFileConfigSchema.parse({ format: "xlsx" });
      const res = await flatFileConnector.send({ rows: [row(1), row(2), row(3)] }, { config, secret: null, fetch, dryRun: false });
      expect(res.ok).toBe(false);
      expect(res.retryable).toBe(false);
      expect(res.artifact).toBeUndefined();
      expect(res.summary).toMatchObject({ rows: 3, maxRows: 2 });
    } finally {
      if (previous === undefined) delete process.env.EXPORT_MAX_ROWS;
      else process.env.EXPORT_MAX_ROWS = previous;
    }
  });
});
