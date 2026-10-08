/** Largest remainder rounding: integers that sum exactly to 100 (02 section 3, no 99 % or 101 % totals). */
export function largestRemainder(values: readonly number[]): number[] {
  const total = values.reduce((a, b) => a + (b > 0 ? b : 0), 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(v, 0) / total) * 100);
  const floors = raw.map(Math.floor);
  let remaining = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    remaining -= 1;
  }
  return floors;
}

export const DEFAULT_MIN_COUNT = 5;
export const LOW_SAMPLE = 30;

export type SampleStatus = "suppressed" | "low" | "ok";

/** Sample-size rule of R-NF-13: below the floor values are hidden, below 30 a warning is shown. */
export function sampleStatus(base: number | null | undefined, minCount = DEFAULT_MIN_COUNT): SampleStatus {
  if (base === null || base === undefined) return "ok";
  if (base < minCount) return "suppressed";
  if (base < LOW_SAMPLE) return "low";
  return "ok";
}

/** Share of provisional records as a whole percentage (0 to 100). */
export function provisionalPercent(share: number | null | undefined): number {
  if (!share || share <= 0) return 0;
  const pct = share * 100;
  // Never show a non-zero share as "0 %".
  return pct < 1 ? 1 : Math.round(pct);
}

/** Hours between an ISO timestamp and now. */
export function hoursSince(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now.getTime() - t) / 3_600_000));
}

/** Whole minutes between an ISO timestamp and now. */
export function minutesSince(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const ts = new Date(iso).getTime();
  return Number.isNaN(ts) ? null : Math.max(0, Math.floor((now.getTime() - ts) / 60_000));
}

export function newId(prefix = "w"): string {
  const rnd =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rnd}`;
}

/** Formats a calendar day (YYYY-MM-DD) without any time zone shift. */
export function formatIsoDay(iso: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(d);
}

/** "2 mars - 2 juin 2026": the year is written once when both days share it. */
export function formatIsoRange(from: string | undefined, to: string | undefined, locale: string): string {
  if (!from && !to) return "";
  const full: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
  if (!from || !to) return formatIsoDay((from ?? to) as string, locale, full);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const start = formatIsoDay(from, locale, sameYear ? { day: "numeric", month: "long" } : full);
  return `${start} - ${formatIsoDay(to, locale, full)}`;
}
