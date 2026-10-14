"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { StateTag } from "@/features/shell/ui/StateTag";
import type { Selection } from "../api/types";
import { formatChange } from "../lib/flows";
import { DEFAULT_MIN_COUNT, formatCount, formatPercent, formatValue } from "../lib/format";
import { ariaSort, sortFlowRows, sortRows, type FlowSortKey, type FlowTableRow, type SortDir, type SortKey, type TableRow } from "../lib/table";

export interface MapTableProps {
  caption: string;
  rows: readonly TableRow[];
  kind: "count" | "rate";
  selection: Selection;
  onSelect: (selection: Selection) => void;
  /** Origin-destination pairs of the "flows" view; the view is offered only when given. */
  flows?: readonly FlowTableRow[];
  flowsCaption?: string;
  /** Minimal cell size: suppressed values print "< n" (R-NF-13). */
  minCount?: number;
  /** Entries / exits columns are shown when the flows of the period are known. */
  showFlowColumns?: boolean;
}

/** Non-cartographic equivalent of the map: same data, same selection actions, sortable (01-dashboard.md section 6). */
export function MapTable({ caption, rows, kind, selection, onSelect, flows, flowsCaption, minCount = DEFAULT_MIN_COUNT, showFlowColumns = false }: MapTableProps) {
  const t = useTranslations("map.table");
  const locale = useLocale();
  const [view, setView] = useState<"places" | "flows">("places");
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "value", dir: "desc" });
  const [flowSort, setFlowSort] = useState<{ key: FlowSortKey; dir: SortDir }>({ key: "value", dir: "desc" });
  const sorted = useMemo(() => sortRows(rows, sort.key, sort.dir, locale), [rows, sort, locale]);
  const sortedFlows = useMemo(() => sortFlowRows(flows ?? [], flowSort.key, flowSort.dir, locale), [flows, flowSort, locale]);
  const hasFlows = flows !== undefined;

  const header = <K extends string>(key: K, label: string, current: { key: K; dir: SortDir }, set: (s: { key: K; dir: SortDir }) => void, numeric = false) => (
    <th scope="col" aria-sort={ariaSort(key, current.key, current.dir)} className={numeric ? "num" : undefined}>
      <button type="button" className="map-sort" aria-label={t("sortBy", { column: label })} onClick={() => set({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" })}>
        {label}
        <span aria-hidden="true">{current.key === key ? (current.dir === "asc" ? " ▲" : " ▼") : ""}</span>
      </button>
    </th>
  );
  const placeHeader = (key: SortKey, label: string, numeric = false) => header(key, label, sort, setSort, numeric);
  const flowHeader = (key: FlowSortKey, label: string, numeric = false) => header(key, label, flowSort, setFlowSort, numeric);

  const isSelected = (row: TableRow) => (row.kind === "unit" ? selection?.kind === "unit" && selection.code === row.id : selection?.kind === "site" && selection.id === row.id);
  const count = (v: number | null | undefined) => (v === null ? `< ${minCount}` : formatCount(v, locale, minCount));

  return (
    <div className="map-tableview">
      {hasFlows ? (
        <div className="map-seg" role="group" aria-label={t("viewAria")}>
          <button type="button" className="map-seg-btn" aria-pressed={view === "places"} onClick={() => setView("places")}>
            {t("viewPlaces")}
          </button>
          <button type="button" className="map-seg-btn" aria-pressed={view === "flows"} onClick={() => setView("flows")}>
            {t("viewFlows")}
          </button>
        </div>
      ) : null}
      <div className="ui-tablewrap map-tablewrap">
        {view === "places" || !hasFlows ? (
          <table className="ui-table">
            <caption>{caption}</caption>
            <thead>
              <tr>
                {placeHeader("name", t("name"))}
                <th scope="col">{t("kind")}</th>
                {placeHeader("value", t("value"), true)}
                {showFlowColumns ? placeHeader("entries", t("entries"), true) : null}
                {showFlowColumns ? placeHeader("exits", t("exits"), true) : null}
                {placeHeader("class", t("class"), true)}
                {placeHeader("state", t("state"))}
                {placeHeader("alert", t("alert"))}
                {placeHeader("provisional", t("provisional"), true)}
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
                  {showFlowColumns ? <td className="num">{row.entries === undefined ? "-" : count(row.entries)}</td> : null}
                  {showFlowColumns ? <td className="num">{row.exits === undefined ? "-" : count(row.exits)}</td> : null}
                  <td className="num">{row.classIndex ?? "-"}</td>
                  <td>{row.state ? <StateTag state={row.state} /> : "-"}</td>
                  <td>{row.alert > 0 ? `! ${t("yes")}` : t("no")}</td>
                  <td className="num">{formatPercent(row.provisionalShare, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="ui-table">
            <caption>{flowsCaption ?? caption}</caption>
            <thead>
              <tr>
                {flowHeader("origin", t("origin"))}
                {flowHeader("destination", t("destination"))}
                <th scope="col">{t("direction")}</th>
                {flowHeader("value", t("value"), true)}
                {flowHeader("change", t("change"), true)}
              </tr>
            </thead>
            <tbody>
              {sortedFlows.length === 0 ? (
                <tr>
                  <td colSpan={5}>{t("noFlows")}</td>
                </tr>
              ) : (
                sortedFlows.map((row) => {
                  const change = formatChange(row.value, row.previous, locale);
                  return (
                    <tr key={row.id}>
                      <th scope="row">
                        {row.unitCode ? (
                          <button type="button" className="map-rowbtn" aria-label={t("selectFlow", { origin: row.origin, destination: row.destination })} onClick={() => onSelect({ kind: "unit", code: row.unitCode as string })}>
                            {row.origin}
                          </button>
                        ) : (
                          row.origin
                        )}
                      </th>
                      <td>{row.destination}</td>
                      <td>{row.direction === "in" ? t("directionIn") : t("directionOut")}</td>
                      <td className="num">{count(row.value)}</td>
                      <td className="num">{change === null ? "-" : change === "fresh" ? t("fresh") : change.text}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
