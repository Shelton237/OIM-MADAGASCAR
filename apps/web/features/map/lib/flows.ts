import type { FlowDirection, FlowsResponse } from "../api/types";

/**
 * Origin-destination flows as the map draws them (GET /map/flows). One datum is a pair (unit or other countries, monitoring
 * point) in one direction; the canvas groups the points of a hub at the current zoom. Suppressed pairs (below the minimal
 * cell size, R-NF-13) are never drawn: their number is unknown, the table prints "< n".
 */
export interface FlowDatum {
  id: string;
  direction: FlowDirection;
  /** Administrative unit at the other end; null for other countries. */
  unitCode: string | null;
  /** Key of the "other countries" unit; null for a unit of the country. */
  abroadKey: string | null;
  siteId: string | null;
  value: number;
  previous: number | null;
}

export interface AbroadAnchor {
  key: string;
  label: string;
  anchor?: [number, number];
}

export function flowData(response: FlowsResponse | undefined | null): FlowDatum[] {
  if (!response) return [];
  const out: FlowDatum[] = [];
  for (const i of response.items) {
    const unitCode = response.direction === "in" ? i.originCode : i.destCode;
    if (i.value === null || i.value <= 0 || !unitCode) continue;
    out.push({ id: `${response.direction}:${unitCode}:${i.siteId}`, direction: response.direction, unitCode, abroadKey: null, siteId: i.siteId, value: i.value, previous: i.previousValue });
  }
  for (const a of response.abroad) {
    if (a.value === null || a.value <= 0) continue;
    out.push({ id: `${response.direction}:abroad:${a.key}`, direction: response.direction, unitCode: null, abroadKey: a.key, siteId: null, value: a.value, previous: a.previousValue });
  }
  return out;
}

export interface UnitFlowSummary {
  entries: number | null;
  exits: number | null;
  previousEntries: number | null;
  previousExits: number | null;
  /** Share of all entries / exits of the period, 0 to 1. */
  entriesShare: number | null;
  exitsShare: number | null;
  /** True when one pair of the unit is below the minimal cell size: its total is then a lower bound, not shown. */
  partial: boolean;
}

function sideOf(response: FlowsResponse | undefined | null, code: string) {
  if (!response) return { value: null, previous: null, share: null, partial: false };
  const items = response.items.filter((i) => (response.direction === "in" ? i.originCode : i.destCode) === code);
  const abroad = response.abroad.filter((a) => a.key === code);
  const all = [...items, ...abroad];
  if (all.length === 0) return { value: 0, previous: null, share: response.total ? 0 : null, partial: false };
  const partial = all.some((x) => x.suppressed || x.value === null);
  const value = partial ? null : all.reduce((s, x) => s + (x.value ?? 0), 0);
  const previous = all.some((x) => x.previousValue === null) ? null : all.reduce((s, x) => s + (x.previousValue ?? 0), 0);
  const share = value !== null && response.total ? value / response.total : null;
  return { value, previous, share, partial };
}

/** Entries from and exits to one unit, with their share of the period and the preceding period. */
export function unitFlowSummary(code: string, flowsIn: FlowsResponse | undefined | null, flowsOut: FlowsResponse | undefined | null): UnitFlowSummary {
  const a = sideOf(flowsIn, code);
  const b = sideOf(flowsOut, code);
  return { entries: a.value, exits: b.value, previousEntries: a.previous, previousExits: b.previous, entriesShare: a.share, exitsShare: b.share, partial: a.partial || b.partial };
}

/** Entries and exits per site (sum of the pairs), for the table and the site cards. */
export function siteTotals(response: FlowsResponse | undefined | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const i of response?.items ?? []) if (i.value !== null) out.set(i.siteId, (out.get(i.siteId) ?? 0) + i.value);
  return out;
}

/** Relative change, null when there is nothing to compare with. */
export function changeRatio(current: number | null | undefined, previous: number | null | undefined): number | null {
  if (current === null || current === undefined || previous === null || previous === undefined || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

/**
 * Variation printed with a sign AND an arrow (never colour alone, R-NF-20): "▲ +8 %", "▼ −12 %", "= 0 %".
 * `fresh` is returned when the preceding period had no flow at all.
 */
export function formatChange(current: number | null | undefined, previous: number | null | undefined, locale: string): { text: string; trend: "up" | "down" | "flat" } | "fresh" | null {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  if (previous === 0) return current > 0 ? "fresh" : null;
  const ratio = (current - previous) / Math.abs(previous);
  const rounded = Math.round(ratio * 100);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" }).format(rounded / 100);
  if (rounded > 0) return { text: `▲ ${pct}`, trend: "up" };
  if (rounded < 0) return { text: `▼ ${pct}`, trend: "down" };
  return { text: `= ${pct}`, trend: "flat" };
}
