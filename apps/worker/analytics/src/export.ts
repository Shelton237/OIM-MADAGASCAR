import ExcelJS from "exceljs";
import type { AnalyticsMeta } from "@mdp/shared";
import type { WidgetData } from "./widgets";
import type { DrillResult } from "./drilldown";

/** CSV and XLSX export of what a widget shows or of its underlying rows (R-DB-5). */

export interface ExportTable {
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
  /** Header block: data timestamp and provisional share go with every export (R-DB-6). */
  info: [string, string][];
}

/** Neutralises spreadsheet formula injection (cell starting with = + - @ tab CR). */
export function safeCell(v: unknown): string | number | boolean {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "boolean") return v;
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function toCsv(t: ExportTable): string {
  const esc = (v: unknown) => {
    const c = safeCell(v);
    return typeof c === "string" ? `"${c.replace(/"/g, '""')}"` : String(c);
  };
  const lines: string[] = [];
  for (const [k, v] of t.info) lines.push(`${esc(`# ${k}`)},${esc(v)}`);
  lines.push(t.columns.map((c) => esc(c.label)).join(","));
  for (const r of t.rows) lines.push(t.columns.map((c) => esc(r[c.key])).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export async function toXlsx(t: ExportTable): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const ws = wb.addWorksheet(t.title.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Data");
  ws.addRow(t.columns.map((c) => c.label)).font = { bold: true };
  for (const r of t.rows) ws.addRow(t.columns.map((c) => safeCell(r[c.key])));
  ws.columns.forEach((col) => {
    col.width = 18;
  });
  const info = wb.addWorksheet("Info");
  for (const [k, v] of t.info) info.addRow([k, safeCell(v)]);
  info.getColumn(1).width = 28;
  info.getColumn(2).width = 48;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function infoBlock(meta: AnalyticsMeta | null, extra: [string, string][] = []): [string, string][] {
  const out: [string, string][] = [...extra];
  if (meta) {
    out.push(["Data as of", meta.asOf ?? "n/a"]);
    out.push(["Provisional records (%)", String(Math.round(meta.provisionalShare * 1000) / 10)]);
    out.push(["Records", String(meta.nRecords)]);
    out.push(["Period", `${meta.period.from ?? "start"} / ${meta.period.to ?? "end"} (${meta.period.grain})`]);
    out.push(["States", meta.states.join(", ")]);
  }
  return out;
}

/** Flat table of the data displayed by a widget. */
export function widgetTable(title: string, data: WidgetData): Pick<ExportTable, "columns" | "rows"> {
  switch (data.type) {
    case "kpi":
      return { columns: [{ key: "indicator", label: "indicator" }, { key: "value", label: "value" }, { key: "nRecords", label: "records" }], rows: [{ indicator: data.kpi.code, value: data.kpi.value, nRecords: data.kpi.nRecords }] };
    case "timeseries": {
      const rows = data.series.flatMap((s) => s.points.map((p) => ({ indicator: s.code, period: p.t, value: p.value, nRecords: p.nRecords, provisionalShare: p.provisionalShare })));
      return { columns: ["indicator", "period", "value", "nRecords", "provisionalShare"].map((k) => ({ key: k, label: k })), rows };
    }
    case "bar":
    case "donut":
    case "table": {
      const rows = (data.type === "table" ? data.rows : data.items).map((i) => ({ key: i.key, label: i.label, value: i.value, share: i.share ?? null, nRecords: i.nRecords, provisionalShare: i.provisionalShare }));
      return { columns: ["key", "label", "value", "share", "nRecords", "provisionalShare"].map((k) => ({ key: k, label: k })), rows };
    }
    case "stacked_bar": {
      const rows = data.series.flatMap((s) => s.points.map((p) => ({ series: s.key, period: p.t, value: p.value })));
      return { columns: ["series", "period", "value"].map((k) => ({ key: k, label: k })), rows };
    }
    case "gauge":
      return { columns: ["value", "min", "max"].map((k) => ({ key: k, label: k })), rows: [{ value: data.value, min: data.min, max: data.max }] };
    case "map":
      return {
        columns: ["unitCode", "name", "value", "nRecords", "provisionalShare", "alertCount"].map((k) => ({ key: k, label: k })),
        rows: data.map.items.map((i) => ({ unitCode: i.unitCode, name: i.name, value: i.value, nRecords: i.nRecords, provisionalShare: i.provisionalShare, alertCount: i.alertCount })),
      };
    case "text":
      return { columns: [{ key: "text", label: title }], rows: [{ text: data.text?.fr ?? "" }] };
  }
}

export function drillTable(title: string, d: DrillResult, meta: AnalyticsMeta | null): ExportTable {
  return { title, columns: d.columns, rows: d.rows, info: infoBlock(meta, [["Content", d.mode]]) };
}
