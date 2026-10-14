import type { DataState } from "../api/types";

/** Rows of the table that replaces the map for keyboard and screen-reader users (01-dashboard.md section 6). */
export interface TableRow {
  kind: "unit" | "site";
  id: string;
  name: string;
  value: number | null;
  /** 1-based class among the legend classes, null when no data or not classified (sites). */
  classIndex: number | null;
  state?: DataState;
  alert: 0 | 1 | 2;
  provisionalShare: number;
  /** Entries from the unit (or at the site) and exits to it, when the flows are known; null when suppressed. */
  entries?: number | null;
  exits?: number | null;
}

/** One origin-destination pair of the "flows" view of the table. */
export interface FlowTableRow {
  id: string;
  direction: "in" | "out";
  origin: string;
  destination: string;
  /** null when below the minimal cell size (printed "< n"). */
  value: number | null;
  previous: number | null;
  /** Unit to select when the row is activated. */
  unitCode: string | null;
}

export type SortKey = "name" | "value" | "class" | "state" | "alert" | "provisional" | "entries" | "exits";
export type SortDir = "asc" | "desc";

function compareNullable(a: number | null, b: number | null, dir: SortDir): number {
  // Missing values always go last, whatever the direction.
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

export function sortRows(rows: readonly TableRow[], key: SortKey, dir: SortDir, locale = "en"): TableRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const sorted = [...rows].sort((a, b) => {
    switch (key) {
      case "name":
        return sign * a.name.localeCompare(b.name, locale, { numeric: true });
      case "value":
        return compareNullable(a.value, b.value, dir);
      case "class":
        return compareNullable(a.classIndex, b.classIndex, dir);
      case "alert":
        return sign * (a.alert - b.alert);
      case "provisional":
        return sign * (a.provisionalShare - b.provisionalShare);
      case "state":
        return sign * (a.state ?? "").localeCompare(b.state ?? "");
      case "entries":
        return compareNullable(a.entries ?? null, b.entries ?? null, dir);
      case "exits":
        return compareNullable(a.exits ?? null, b.exits ?? null, dir);
    }
  });
  return sorted;
}

export type FlowSortKey = "origin" | "destination" | "value" | "change";

/** Flows sorted by a column; suppressed values and unknown changes always go last. */
export function sortFlowRows(rows: readonly FlowTableRow[], key: FlowSortKey, dir: SortDir, locale = "en"): FlowTableRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const change = (r: FlowTableRow) => (r.value !== null && r.previous ? (r.value - r.previous) / Math.abs(r.previous) : null);
  return [...rows].sort((a, b) => {
    switch (key) {
      case "origin":
        return sign * a.origin.localeCompare(b.origin, locale, { numeric: true });
      case "destination":
        return sign * a.destination.localeCompare(b.destination, locale, { numeric: true });
      case "value":
        return compareNullable(a.value, b.value, dir);
      case "change":
        return compareNullable(change(a), change(b), dir);
    }
  });
}

/** aria-sort value for a column header. */
export function ariaSort<K extends string>(column: K, sortKey: K, dir: SortDir): "ascending" | "descending" | "none" {
  if (column !== sortKey) return "none";
  return dir === "asc" ? "ascending" : "descending";
}
