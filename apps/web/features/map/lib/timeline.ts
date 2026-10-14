import type { TimeStep } from "../api/types";

/** Dates are ISO calendar dates (YYYY-MM-DD) handled in UTC, so stepping never depends on the browser time zone. */
export interface Period {
  index: number;
  /** First day of the period, clamped to the available range. */
  start: string;
  /** Last day of the period, clamped to the available range. */
  end: string;
}

const DAY_MS = 86_400_000;

export function parseDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) throw new Error(`Invalid date: ${iso}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * DAY_MS);
}

/** Monday of the week containing d. */
function weekStart(d: Date): Date {
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(d, -dow);
}

function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function nextBoundary(d: Date, step: TimeStep): Date {
  if (step === "day") return addDays(d, 1);
  if (step === "week") return addDays(d, 7);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

/** Periods covering [start, end] by day, ISO week (Monday) or calendar month; the first and last are clamped to the range. */
export function buildPeriods(startIso: string, endIso: string, step: TimeStep): Period[] {
  const start = parseDate(startIso);
  const end = parseDate(endIso);
  if (end < start) return [];
  let cursor = step === "day" ? start : step === "week" ? weekStart(start) : monthStart(start);
  const periods: Period[] = [];
  while (cursor <= end) {
    const next = nextBoundary(cursor, step);
    const from = cursor < start ? start : cursor;
    const lastDay = addDays(next, -1);
    const to = lastDay > end ? end : lastDay;
    periods.push({ index: periods.length, start: toIso(from), end: toIso(to) });
    cursor = next;
  }
  return periods;
}

/** Index of the period containing `iso`, or the nearest one; used to keep the date when the step changes. */
export function periodIndexFor(periods: readonly Period[], iso: string): number {
  if (periods.length === 0) return 0;
  const found = periods.findIndex((p) => iso >= p.start && iso <= p.end);
  if (found >= 0) return found;
  return iso < (periods[0] as Period).start ? 0 : periods.length - 1;
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, Math.round(index)));
}

/** Index change for a keyboard key on the slider (arrows +-1, Page keys +-7, Home and End jump to the ends); null if not handled. */
export function indexAfterKey(key: string, index: number, length: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clampIndex(index + 1, length);
    case "ArrowLeft":
    case "ArrowDown":
      return clampIndex(index - 1, length);
    case "PageUp":
      return clampIndex(index + 7, length);
    case "PageDown":
      return clampIndex(index - 7, length);
    case "Home":
      return 0;
    case "End":
      return clampIndex(length - 1, length);
    default:
      return null;
  }
}

export const SPEEDS = [1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/** Delay between two periods during playback: 150 ms per period at 1x (93 days replay in about 14 s), less at 2x and 4x. */
export const PLAYBACK_BASE_MS = 150;
export function playbackInterval(speed: Speed, baseMs = PLAYBACK_BASE_MS): number {
  return Math.round(baseMs / speed);
}

/** Sum of daily values per period (bars of the slider histogram); null when the series is unknown. */
export function sumByPeriod(values: readonly { date: string; value: number }[] | undefined, periods: readonly Period[]): number[] | null {
  if (!values) return null;
  const out = periods.map(() => 0);
  let at = 0;
  const sorted = [...values].sort((a, b) => a.date.localeCompare(b.date));
  for (const p of sorted) {
    while (at < periods.length && p.date > (periods[at] as Period).end) at += 1;
    if (at >= periods.length) break;
    if (p.date >= (periods[at] as Period).start) out[at] = (out[at] as number) + p.value;
  }
  return out;
}

/** Indexes of the periods that contain at least one of the dates (alert markers of the slider). */
export function periodsWithDates(dates: readonly string[], periods: readonly Period[]): Set<number> {
  const out = new Set<number>();
  for (const d of dates) {
    const i = periods.findIndex((p) => d >= p.start && d <= p.end);
    if (i >= 0) out.add(i);
  }
  return out;
}

/** Next index during playback; `done` is true once the last period is reached. */
export function nextPlayIndex(index: number, length: number): { index: number; done: boolean } {
  if (length <= 1) return { index: 0, done: true };
  const next = Math.min(length - 1, index + 1);
  return { index: next, done: next >= length - 1 };
}

/** Date label for a period with locale-aware formatting; a range for week and month. */
export function periodLabel(period: Period, step: TimeStep, locale: string, long = false): string {
  const opts: Intl.DateTimeFormatOptions = long
    ? { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
    : { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" };
  const fmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, opts);
  const from = fmt.format(parseDate(period.start));
  if (step === "day" || period.start === period.end) return from;
  return `${from} – ${fmt.format(parseDate(period.end))}`;
}

/** Compact label of a period for ticks and the current date of the play bar: day/month, or month/year for a monthly step. */
export function periodTick(period: Period, step: TimeStep, locale: string): string {
  const opts: Intl.DateTimeFormatOptions =
    step === "month" ? { month: "2-digit", year: "2-digit", timeZone: "UTC" } : { day: "2-digit", month: "2-digit", timeZone: "UTC" };
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, opts).format(parseDate(period.start));
}
