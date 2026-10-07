import type { Grain } from "@mdp/shared";

/** Calendar arithmetic on YYYY-MM-DD strings, in UTC so that results never depend on the server time zone. */

export const PROJECT_TIME_ZONE = "Indian/Antananarivo";

const MS_DAY = 86_400_000;

export function parseDay(day: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`Invalid day: ${day}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function formatDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return formatDay(new Date(parseDay(day).getTime() + n * MS_DAY));
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseDay(a).getTime() - parseDay(b).getTime()) / MS_DAY);
}

/** First day of the period containing `day`: the day itself, the Monday (ISO week) or the first of the month. */
export function periodStart(day: string, grain: Grain): string {
  if (grain === "day") return day;
  const d = parseDay(day);
  if (grain === "month") return formatDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return formatDay(new Date(d.getTime() - dow * MS_DAY));
}

/** Last day of the period starting at `start`. */
export function periodEnd(start: string, grain: Grain): string {
  if (grain === "day") return start;
  if (grain === "week") return addDays(start, 6);
  const d = parseDay(start);
  return formatDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

/** Distinct, sorted period starts covering the given days. */
export function periodsOf(days: readonly string[], grain: Grain): string[] {
  return [...new Set(days.map((d) => periodStart(d, grain)))].sort();
}

/** Today in the project time zone as YYYY-MM-DD. */
export function todayInZone(now: Date = new Date(), timeZone: string = PROJECT_TIME_ZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export interface PeriodRange {
  from: string | null;
  to: string | null;
}

/** Resolves absolute / relative period filters (R-DB-3). `lastDays` ends on `to` (default: today). */
export function resolveRange(p: { from?: string; to?: string; lastDays?: number } | undefined, today: string): PeriodRange {
  if (!p) return { from: null, to: null };
  const to = p.to ?? (p.lastDays ? today : null);
  const from = p.from ?? (p.lastDays && to ? addDays(to, -(p.lastDays - 1)) : null);
  return { from, to };
}

/** Lists the period starts between two days (inclusive), used to fill gaps in series. */
export function enumeratePeriods(from: string, to: string, grain: Grain): string[] {
  const out: string[] = [];
  let cur = periodStart(from, grain);
  const last = periodStart(to, grain);
  let guard = 0;
  while (cur <= last && guard++ < 5000) {
    out.push(cur);
    cur = grain === "day" ? addDays(cur, 1) : grain === "week" ? addDays(cur, 7) : addDays(periodEnd(cur, "month"), 1);
  }
  return out;
}
