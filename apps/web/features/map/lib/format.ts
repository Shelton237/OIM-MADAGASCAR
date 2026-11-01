import type { DataState, StateBreakdown } from "../api/types";
import { DATA_STATES } from "../api/types";

export const DEFAULT_MIN_COUNT = 5;

/** Counts under the minimal cohort size are never shown (R-NF-13): "< 5" replaces them. A zero stays a zero. */
export function isSuppressed(n: number, minCount = DEFAULT_MIN_COUNT): boolean {
  return n > 0 && n < minCount;
}

export function formatCount(n: number | null | undefined, locale: string, minCount = DEFAULT_MIN_COUNT): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  if (isSuppressed(n, minCount)) return `< ${minCount}`;
  return new Intl.NumberFormat(locale).format(n);
}

/** Indicator value; only "count" indicators are subject to suppression. */
export function formatValue(value: number | null | undefined, kind: "count" | "rate", locale: string, minCount = DEFAULT_MIN_COUNT): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  if (kind === "count") return formatCount(value, locale, minCount);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

export function formatPercent(share: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(share);
}

export function formatDateTime(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Indian/Antananarivo",
  }).format(d);
}

/** Total of a breakdown and the share of records that are not yet validated (provisional, in review, ingested). */
export function provisionalShareOf(breakdown: StateBreakdown): { total: number; share: number } {
  let total = 0;
  let open = 0;
  for (const state of DATA_STATES) {
    const n = breakdown[state] ?? 0;
    total += n;
    if (state === "ingested" || state === "provisional" || state === "under_review" || state === "regional_review") open += n;
  }
  return { total, share: total === 0 ? 0 : open / total };
}

export function breakdownEntries(breakdown: StateBreakdown): { state: DataState; count: number }[] {
  return DATA_STATES.map((state) => ({ state, count: breakdown[state] ?? 0 }));
}
