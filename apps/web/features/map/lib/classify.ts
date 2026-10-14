import type { Classification } from "../api/types";
import { RAMP_SIZE, slotFor } from "./palette";

/**
 * ONE classification for the map fill and its legend: the classes computed here colour the units (prepare.ts) and print the
 * legend bounds (MapLegend), so the two can never disagree. Default: 5 quantile classes, the size of the token ramp.
 */
export const MIN_CLASSES = 3;
export const MAX_CLASSES = RAMP_SIZE;
export const DEFAULT_CLASSIFICATION: Classification = { method: "quantile", classes: MAX_CLASSES };

/** Rounds to 3 significant digits so legend bounds stay readable ("0 · 50 · 200 · 500"). */
export function niceRound(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  return Number(value.toPrecision(3));
}

function quantile(sorted: number[], q: number): number {
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

function clampClasses(n: number): number {
  return Math.min(MAX_CLASSES, Math.max(MIN_CLASSES, Math.round(n)));
}

/** Strictly increasing boundaries inside (min, max]; duplicates (frequent with quantiles) are removed. */
function tidy(breaks: number[], min: number, max: number): number[] {
  const out: number[] = [];
  for (const b of breaks.map(niceRound).sort((x, y) => x - y)) {
    if (b > min && b <= max && (out.length === 0 || b > (out[out.length - 1] as number))) out.push(b);
  }
  return out;
}

/**
 * Inner boundaries of the classes (classes - 1 at most). A value v is in class k (1-based)
 * when exactly k - 1 boundaries are <= v. The number of classes drops when the data has too few distinct values.
 */
export function computeBreaks(values: readonly number[], classification: Classification = DEFAULT_CLASSIFICATION): number[] {
  if (classification.method === "manual") {
    const manual = [...new Set(classification.breaks ?? [])].filter(Number.isFinite).sort((a, b) => a - b);
    return manual.slice(0, MAX_CLASSES - 1);
  }
  const finite = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) return [];
  const n = clampClasses(classification.classes);
  const min = finite[0] as number;
  const max = finite[finite.length - 1] as number;
  if (min === max) return [];
  const raw: number[] = [];
  for (let k = 1; k < n; k++) {
    raw.push(classification.method === "equal" ? min + ((max - min) * k) / n : quantile(finite, k / n));
  }
  return tidy(raw, min, max);
}

/** 1-based class of a value; null when there is no data. */
export function classIndex(value: number | null | undefined, breaks: readonly number[]): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  let k = 1;
  for (const b of breaks) if (value >= b) k += 1;
  return k;
}

export interface LegendClass {
  /** 1-based class index. */
  index: number;
  /** Ramp slot 1 to 5 (`--map-ramp-1` to `--map-ramp-5`). */
  slot: number;
  from: number;
  to: number;
}

export interface Legend {
  classes: LegendClass[];
  /** [min, ...breaks, max]: the numbers printed under the swatches. */
  bounds: number[];
  min: number;
  max: number;
}

export function buildLegend(values: readonly number[], breaks: readonly number[]): Legend | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  const min = Math.min(...finite, ...(breaks.length ? [breaks[0] as number] : []));
  const lastBreak = breaks.length ? (breaks[breaks.length - 1] as number) : -Infinity;
  const max = Math.max(...finite, lastBreak);
  const bounds = [min, ...breaks, max];
  const count = breaks.length + 1;
  const classes = Array.from({ length: count }, (_, i) => ({
    index: i + 1,
    slot: slotFor(i + 1, count),
    from: bounds[i] as number,
    to: bounds[i + 1] as number,
  }));
  return { classes, bounds, min, max };
}

/** Ramp slot of a value (0 = no data). */
export function slotOf(value: number | null | undefined, breaks: readonly number[]): number {
  const index = classIndex(value, breaks);
  return index === null ? 0 : slotFor(index, breaks.length + 1);
}
