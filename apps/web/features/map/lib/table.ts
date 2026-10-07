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
}

export type SortKey = "name" | "value" | "class" | "state" | "alert" | "provisional";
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
    }
  });
  return sorted;
}

/** aria-sort value for a column header. */
export function ariaSort(column: SortKey, sortKey: SortKey, dir: SortDir): "ascending" | "descending" | "none" {
  if (column !== sortKey) return "none";
  return dir === "asc" ? "ascending" : "descending";
}
