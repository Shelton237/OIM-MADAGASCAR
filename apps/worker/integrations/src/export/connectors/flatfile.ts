import ExcelJS from "exceljs";
import { z } from "zod";
import { normalizeZip } from "../../reports/zip";
import type { ExportPoint } from "../points";
import type { ExportConnector } from "./types";

/** Flat file connector: the "transmission" is a CSV or Excel file kept on the job for download. */

export const flatFileConfigSchema = z.object({
  format: z.enum(["csv", "xlsx"]).default("csv"),
  delimiter: z.enum([",", ";", "\t"]).default(","),
  fileNamePrefix: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).default("export"),
});
export type FlatFileConfig = z.infer<typeof flatFileConfigSchema>;

const HEADER = ["element", "org_unit", "unit_code", "indicator", "period", "value"] as const;

export interface FlatRow {
  element: string;
  org_unit: string;
  unit_code: string;
  indicator: string;
  period: string;
  value: number;
}

/** RFC 4180 quoting plus neutralisation of spreadsheet formulas. */
export function csvCell(v: string | number, delimiter: string): string {
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: FlatRow[], delimiter: string): string {
  const lines = [HEADER.join(delimiter), ...rows.map((r) => HEADER.map((h) => csvCell(r[h], delimiter)).join(delimiter))];
  return lines.join("\r\n") + "\r\n";
}

export const flatFileConnector: ExportConnector<FlatFileConfig> = {
  kind: "flatfile",
  configSchema: flatFileConfigSchema,
  periodType: () => undefined,

  buildPayload(points: ExportPoint[]) {
    const rows: FlatRow[] = points.map((p) => ({
      element: p.element,
      org_unit: p.unit,
      unit_code: p.unitCode,
      indicator: p.indicatorCode,
      period: p.period,
      value: p.value,
    }));
    return { columns: [...HEADER], rows };
  },

  async send(payload, ctx) {
    const { rows } = payload as { rows: FlatRow[] };
    const c = ctx.config;
    if (c.format === "csv") {
      // UTF-8 with BOM so that Excel opens accents correctly.
      const data = Buffer.from("﻿" + toCsv(rows, c.delimiter), "utf8");
      return {
        ok: true,
        retryable: false,
        summary: { rows: rows.length, format: "csv" },
        counts: { imported: rows.length, updated: 0, ignored: 0, deleted: 0 },
        artifact: { name: `${c.fileNamePrefix}.csv`, type: "text/csv; charset=utf-8", data },
      };
    }
    const wb = new ExcelJS.Workbook();
    wb.created = wb.modified = new Date(Date.UTC(2000, 0, 1));
    const ws = wb.addWorksheet("export");
    ws.addRow([...HEADER]);
    for (const r of rows) ws.addRow(HEADER.map((h) => r[h]));
    const data = normalizeZip(Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer));
    return {
      ok: true,
      retryable: false,
      summary: { rows: rows.length, format: "xlsx" },
      counts: { imported: rows.length, updated: 0, ignored: 0, deleted: 0 },
      artifact: { name: `${c.fileNamePrefix}.xlsx`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data },
    };
  },
};
