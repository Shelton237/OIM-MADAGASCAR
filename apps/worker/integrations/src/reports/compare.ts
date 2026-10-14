import type { ReportPeriod } from "@mdp/shared";
import { isoWeek } from "../export/periods";

/**
 * Previous period of a report (N-1), for the placeholders {ind.CODE.prev}, {ind.CODE.delta}, {ind.CODE.delta_pct} and
 * {period.prev.*}. Whole calendar months (a month, a quarter, a year) give the same number of months just before;
 * anything else (a week, a round, custom dates) gives the same number of days just before.
 */

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const parse = (d: string) => {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, day));
};
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export function previousPeriod(p: ReportPeriod): ReportPeriod {
  const start = parse(p.start);
  const end = parse(p.end);
  const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
  const wholeMonths = start.getUTCDate() === 1 && new Date(end.getTime() + DAY).getUTCDate() === 1;
  if (wholeMonths) {
    const months = (end.getUTCFullYear() * 12 + end.getUTCMonth()) - (start.getUTCFullYear() * 12 + start.getUTCMonth()) + 1;
    const ps = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - months, 1));
    const pe = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 0));
    let label = `${iso(ps)} - ${iso(pe)}`;
    if (months === 1) label = `${ps.getUTCFullYear()}-${pad(ps.getUTCMonth() + 1)}`;
    else if (months === 3 && ps.getUTCMonth() % 3 === 0) label = `${ps.getUTCFullYear()}-Q${ps.getUTCMonth() / 3 + 1}`;
    else if (months === 12 && ps.getUTCMonth() === 0) label = String(ps.getUTCFullYear());
    return { start: iso(ps), end: iso(pe), label, type: p.type };
  }
  const ps = new Date(start.getTime() - days * DAY);
  const pe = new Date(start.getTime() - DAY);
  let label = `${iso(ps)} - ${iso(pe)}`;
  if (days === 7 && (ps.getUTCDay() || 7) === 1) {
    const { year, week } = isoWeek(ps);
    label = `${year}-W${pad(week)}`;
  }
  return { start: iso(ps), end: iso(pe), label, type: p.type };
}
