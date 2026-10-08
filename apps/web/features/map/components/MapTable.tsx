"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { StateTag } from "@/features/shell/ui/StateTag";
import type { Selection } from "../api/types";
import { formatPercent, formatValue } from "../lib/format";
import { ariaSort, sortRows, type SortDir, type SortKey, type TableRow } from "../lib/table";

export interface MapTableProps {
  caption: string;
  rows: readonly TableRow[];
  kind: "count" | "rate";
  selection: Selection;
  onSelect: (selection: Selection) => void;
}

/** Non-cartographic equivalent of the map: same data, same selection actions, sortable (01-dashboard.md section 6). */
export function MapTable({ caption, rows, kind, selection, onSelect }: MapTableProps) {
  const t = useTranslations("map.table");
  const locale = useLocale();
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "value", dir: "desc" });
  const sorted = useMemo(() => sortRows(rows, sort.key, sort.dir, locale), [rows, sort, locale]);

  const header = (key: SortKey, label: string, numeric = false) => (
    <th scope="col" aria-sort={ariaSort(key, sort.key, sort.dir)} className={numeric ? "num" : undefined}>
      <button
        type="button"
        className="map-sort"
        aria-label={t("sortBy", { column: label })}
        onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" }))}
      >
        {label}
        <span aria-hidden="true">{sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}</span>
      </button>
    </th>
  );

  const isSelected = (row: TableRow) => (row.kind === "unit" ? selection?.kind === "unit" && selection.code === row.id : selection?.kind === "site" && selection.id === row.id);

  return (
    <div className="ui-tablewrap map-tablewrap">
      <table className="ui-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {header("name", t("name"))}
            <th scope="col">{t("kind")}</th>
            {header("value", t("value"), true)}
            {header("class", t("class"), true)}
            {header("state", t("state"))}
            {header("alert", t("alert"))}
            {header("provisional", t("provisional"), true)}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={`${row.kind}:${row.id}`} aria-selected={isSelected(row)} data-selected={isSelected(row) || undefined}>
              <th scope="row">
                <button
                  type="button"
                  className="map-rowbtn"
                  aria-label={t("select", { name: row.name })}
                  onClick={() => onSelect(row.kind === "unit" ? { kind: "unit", code: row.id } : { kind: "site", id: row.id })}
                >
                  {row.name}
                </button>
              </th>
              <td>{row.kind === "unit" ? t("units") : t("sites")}</td>
              <td className="num">{formatValue(row.value, kind, locale)}</td>
              <td className="num">{row.classIndex ?? "-"}</td>
              <td>{row.state ? <StateTag state={row.state} /> : "-"}</td>
              <td>{row.alert > 0 ? `! ${t("yes")}` : t("no")}</td>
              <td className="num">{formatPercent(row.provisionalShare, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
