import type { Classification, LocalizedText, MapLegend } from "@mdp/shared";

/** Colour-scale classification of a choropleth (R-MP-2). Pure and deterministic. */

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0] as number;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (idx - lo);
}

function roundNice(v: number): number {
  if (!Number.isFinite(v)) return v;
  const abs = Math.abs(v);
  if (abs >= 100) return Math.round(v);
  if (abs >= 10) return Math.round(v * 10) / 10;
  return Math.round(v * 100) / 100;
}

/** Builds the legend. Breaks are the upper bounds of every class but the last, strictly ascending. */
export function buildLegend(values: readonly number[], c: Classification, unit: LocalizedText | null): MapLegend {
  const data = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const min = data.length ? (data[0] as number) : null;
  const max = data.length ? (data[data.length - 1] as number) : null;
  let breaks: number[] = [];
  if (c.method === "manual" && c.breaks) {
    breaks = [...c.breaks];
  } else if (data.length > 0 && min !== max) {
    const n = c.classes;
    if (c.method === "equal") {
      for (let i = 1; i < n; i++) breaks.push(roundNice((min as number) + (((max as number) - (min as number)) * i) / n));
    } else {
      for (let i = 1; i < n; i++) breaks.push(roundNice(quantile(data, i / n)));
    }
    breaks = breaks.filter((b, i, a) => (i === 0 || b > (a[i - 1] as number)) && b < (max as number));
  }
  return { method: c.method, breaks, min, max, classes: breaks.length + 1, unit, palette: c.palette ?? null };
}

/** Index of the class of a value: class i covers (breaks[i-1], breaks[i]]; null when there is no value. */
export function classOf(value: number | null, breaks: readonly number[]): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const i = breaks.findIndex((b) => value <= b);
  return i === -1 ? breaks.length : i;
}

/** Largest remainder rounding so that integer percentages add up to 100 (design 02 section 3). */
export function largestRemainder(counts: readonly number[], total: number): number[] {
  if (total <= 0) return counts.map(() => 0);
  const raw = counts.map((c) => (c / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    floors[o.i] = (floors[o.i] as number) + 1;
    left--;
  }
  return floors;
}
