import { niceRound } from "./classify";

/** Proportional circles (R-MP-3, 01-dashboard.md 5.1): the AREA is proportional to the value, so the radius follows its square root. */
export const MIN_RADIUS = 5;
export const MAX_RADIUS = 28;

export function radiusFor(value: number, maxValue: number, min = MIN_RADIUS, max = MAX_RADIUS): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(maxValue) || maxValue <= 0) return 0;
  return min + (max - min) * Math.sqrt(Math.min(1, value / maxValue));
}

export interface ReferenceCircle {
  value: number;
  radius: number;
}

/** Three reference circles (small, medium, large) for the size legend. */
export function referenceCircles(maxValue: number): ReferenceCircle[] {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return [];
  const values = [0.1, 0.4, 1].map((f) => niceRound(maxValue * f)).filter((v) => v > 0);
  return [...new Set(values)].map((value) => ({ value, radius: radiusFor(value, maxValue) }));
}

/** Provisional share from which a site circle gets the dotted ring. */
export const HIGH_PROVISIONAL = 0.5;
