import { provisionalPercent } from "./format";

export type Trend = "up" | "down" | "flat";

/** Days compared by the summary: the last week against the week before. */
export const BRIEF_COMPARE_DAYS = 7;

/**
 * Direction of a change given in percent. A movement of less than one point reads as stable: a reader who is told
 * "up 0.3 %" hears an increase that the figures do not support.
 */
export function trendOf(deltaPct: number | null | undefined): Trend | null {
  if (deltaPct === null || deltaPct === undefined || !Number.isFinite(deltaPct)) return null;
  if (Math.abs(deltaPct) < 1) return "flat";
  return deltaPct > 0 ? "up" : "down";
}

/** Share of validated records as a whole percentage (0 to 100), the complement of the provisional share shown elsewhere. */
export function validatedPercent(provisionalShare: number | null | undefined): number {
  return 100 - provisionalPercent(provisionalShare);
}
