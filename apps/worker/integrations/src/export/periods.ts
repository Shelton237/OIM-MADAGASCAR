import type { ExportSchedule, PeriodType, ReportPeriod } from "@mdp/shared";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const parse = (d: string) => {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, day));
};
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** ISO 8601 week number and week-year of a UTC date. */
export function isoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return { year: t.getUTCFullYear(), week: Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7) };
}

const DAY = 86_400_000;

/**
 * True when [start, end] is exactly one period of this type: one day, one ISO week (Monday to Sunday), one calendar
 * month, quarter or year. "custom" accepts any valid range.
 */
export function periodMatchesType(period: Pick<ReportPeriod, "start" | "end">, type: PeriodType): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(period.start) || !/^\d{4}-\d{2}-\d{2}$/.test(period.end)) return false;
  const s = parse(period.start);
  const e = parse(period.end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || iso(s) !== period.start || iso(e) !== period.end) return false;
  const y = s.getUTCFullYear();
  const m = s.getUTCMonth();
  switch (type) {
    case "daily":
      return period.start === period.end;
    case "weekly":
      return (s.getUTCDay() || 7) === 1 && e.getTime() - s.getTime() === 6 * DAY;
    case "monthly":
      return s.getUTCDate() === 1 && iso(e) === iso(new Date(Date.UTC(y, m + 1, 0)));
    case "quarterly":
      return s.getUTCDate() === 1 && m % 3 === 0 && iso(e) === iso(new Date(Date.UTC(y, m + 3, 0)));
    case "yearly":
      return period.start === `${y}-01-01` && period.end === `${y}-12-31`;
    default:
      return e.getTime() >= s.getTime();
  }
}

/** A period that is not exactly one period of the target's type (audit AUD-02): never sent under another identifier. */
export class PeriodMismatchError extends Error {
  constructor(
    readonly period: Pick<ReportPeriod, "start" | "end">,
    readonly periodType: PeriodType,
  ) {
    super(`The period ${period.start} to ${period.end} is not exactly one ${periodType} period of the target`);
    this.name = "PeriodMismatchError";
  }
}

/**
 * Platform period to the target's period identifier (DHIS2 format: 20260105, 2026W2, 202601, 2026Q1, 2026).
 * When the target imposes its period type (R-DH-2), the period must be exactly one period of that type: a week is
 * never written under the identifier of its month, nor a month under that of its first week (PeriodMismatchError).
 */
export function formatPeriodId(period: ReportPeriod, type: PeriodType | undefined = undefined): string {
  if (type && !periodMatchesType(period, type)) throw new PeriodMismatchError(period, type);
  const t = type ?? period.type;
  const s = parse(period.start);
  switch (t) {
    case "daily":
      return `${s.getUTCFullYear()}${pad(s.getUTCMonth() + 1)}${pad(s.getUTCDate())}`;
    case "weekly": {
      const { year, week } = isoWeek(s);
      return `${year}W${week}`;
    }
    case "monthly":
      return `${s.getUTCFullYear()}${pad(s.getUTCMonth() + 1)}`;
    case "quarterly":
      return `${s.getUTCFullYear()}Q${Math.floor(s.getUTCMonth() / 3) + 1}`;
    case "yearly":
      return String(s.getUTCFullYear());
    default:
      return `${period.start}_${period.end}`;
  }
}

/** Last complete period of a type before `now` (scheduled exports). Weeks run Monday to Sunday. */
export function lastCompletePeriod(type: "weekly" | "monthly" | "quarterly" | "yearly", now: Date): ReportPeriod {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (type === "weekly") {
    const dow = today.getUTCDay() || 7;
    const thisMonday = new Date(today.getTime() - (dow - 1) * 86_400_000);
    const start = new Date(thisMonday.getTime() - 7 * 86_400_000);
    const end = new Date(thisMonday.getTime() - 86_400_000);
    const { year, week } = isoWeek(start);
    return { start: iso(start), end: iso(end), label: `${year}-W${pad(week)}`, type };
  }
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  if (type === "monthly") {
    const start = new Date(Date.UTC(y, m - 1, 1));
    const end = new Date(Date.UTC(y, m, 0));
    return { start: iso(start), end: iso(end), label: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}`, type };
  }
  if (type === "quarterly") {
    const q = Math.floor(m / 3);
    const start = new Date(Date.UTC(y, (q - 1) * 3, 1));
    const end = new Date(Date.UTC(y, q * 3, 0));
    return { start: iso(start), end: iso(end), label: `${start.getUTCFullYear()}-Q${((q + 3) % 4) + 1}`, type };
  }
  return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31`, label: String(y - 1), type };
}

/**
 * Complete periods to export at a scheduled run, oldest first: every period that ended since the previous run
 * (`lastRun`), at most `max` (default 12), and at least the last complete period. With no previous run, only the last.
 */
export function missedPeriods(type: "weekly" | "monthly" | "quarterly" | "yearly", lastRun: Date | null, now: Date, max = 12): ReportPeriod[] {
  const latest = lastCompletePeriod(type, now);
  if (!lastRun) return [latest];
  const alreadyDone = lastCompletePeriod(type, lastRun).start;
  const out: ReportPeriod[] = [latest];
  let p = latest;
  while (out.length < max) {
    const prev = lastCompletePeriod(type, parse(p.start));
    if (prev.start <= alreadyDone) break;
    out.push(prev);
    p = prev;
  }
  return out.reverse();
}

/** Next run strictly after `from`, UTC. */
export function nextRunAfter(s: ExportSchedule, from: Date): Date {
  const at = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), s.hour, s.minute, 0));
  let c = at(from);
  if (s.frequency === "daily") {
    if (c <= from) c = new Date(c.getTime() + 86_400_000);
    return c;
  }
  if (s.frequency === "weekly") {
    const want = s.weekday ?? 1;
    for (let i = 0; i < 8; i++) {
      const cand = new Date(c.getTime() + i * 86_400_000);
      if ((cand.getUTCDay() || 7) === want && cand > from) return cand;
    }
  }
  const dom = s.dayOfMonth ?? 1;
  for (let i = 0; i < 3; i++) {
    const cand = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, dom, s.hour, s.minute, 0));
    if (cand > from) return cand;
  }
  return c;
}
