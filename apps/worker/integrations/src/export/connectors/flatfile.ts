import { PassThrough } from "node:stream";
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

/** Data rows an Excel sheet can hold (1,048,576 rows minus the header). */
export const XLSX_MAX_DATA_ROWS = 1_048_575;
export const DEFAULT_EXPORT_MAX_ROWS = 200_000;

/**
 * Largest file the connector produces (env EXPORT_MAX_ROWS, default 200,000 rows): the file is built in the worker's
 * memory and stored on the job, so an unbounded export could exhaust WORKER_MEM_LIMIT. Never above the Excel limit.
 */
export function exportMaxRows(format: FlatFileConfig["format"], env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.EXPORT_MAX_ROWS?.trim();
  const n = raw ? Number(raw) : NaN;
  const cap = Number.isInteger(n) && n > 0 ? n : DEFAULT_EXPORT_MAX_ROWS;
  return format === "xlsx" ? Math.min(cap, XLSX_MAX_DATA_ROWS) : cap;
}

/**
 * Excel file written with the streaming writer: rows are serialised as they are added instead of building the whole
 * workbook model in memory (inline strings, no shared string table, no styles). The archive is then normalised so
 * that two generations stay byte-identical.
 */
export async function toXlsx(rows: readonly FlatRow[]): Promise<Buffer> {
  return toXlsxTable("export", [...HEADER], rows.map((r) => HEADER.map((h) => r[h])));
}

export type XlsxCell = string | number | boolean | Date | null;

/**
 * One-sheet Excel table (header then rows), written with the same streaming writer and normalised archive as the flat
 * file connector. Reused for the hand-over of a batch to the external regional tool (ADR-0025). Text cells starting with
 * a formula character are prefixed so a spreadsheet never evaluates them.
 */
export async function toXlsxTable(sheet: string, header: readonly string[], rows: readonly (readonly XlsxCell[])[]): Promise<Buffer> {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on("data", (c: Buffer) => chunks.push(c));
  const ended = new Promise<void>((resolve, reject) => {
    sink.on("end", resolve);
    sink.on("error", reject);
  });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: sink, useStyles: false, useSharedStrings: false });
  wb.created = wb.modified = new Date(Date.UTC(2000, 0, 1));
  const ws = wb.addWorksheet(sheet.slice(0, 31) || "export");
  const safe = (v: XlsxCell): string | number | boolean | Date | null => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  ws.addRow([...header]).commit();
  for (const r of rows) ws.addRow(r.map(safe)).commit();
  ws.commit();
  await wb.commit();
  await ended;
  return normalizeZip(Buffer.concat(chunks));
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
    const maxRows = exportMaxRows(c.format);
    if (rows.length > maxRows) {
      return {
        ok: false,
        retryable: false,
        summary: { rows: rows.length, maxRows, format: c.format },
        error: `File too large: ${rows.length} rows, limit ${maxRows} (EXPORT_MAX_ROWS). Narrow the period, units or indicators.`,
      };
    }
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
    const data = await toXlsx(rows);
    return {
      ok: true,
      retryable: false,
      summary: { rows: rows.length, format: "xlsx" },
      counts: { imported: rows.length, updated: 0, ignored: 0, deleted: 0 },
      artifact: { name: `${c.fileNamePrefix}.xlsx`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data },
    };
  },
};
