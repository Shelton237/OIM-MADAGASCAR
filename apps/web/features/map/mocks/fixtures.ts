import type {
  AdminLevel,
  ChoroplethItem,
  ChoroplethResponse,
  DataParams,
  DataState,
  DetailResponse,
  FlowParams,
  FlowsResponse,
  MapLayerDef,
  SiteSymbol,
  StateBreakdown,
  SymbolsResponse,
  TimeStep,
  TimelineResponse,
} from "../api/types";
import { parseDate, toIso } from "../lib/timeline";
import units from "./demo-units.json";

/**
 * Synthetic data for the map (MSW). Everything is generated from the demonstration units: no real data (R-CT-3).
 * Shapes follow the proposals of docs/design/01-dashboard.md section 3.
 */
interface DemoUnits {
  districts: { code: string; name: string; regionCode: string; centroid: [number, number] }[];
  regions: { code: string; name: string; centroid: [number, number] }[];
  sites: { id: string; name: string; unitCode: string; lon: number; lat: number }[];
  alertDistrictCode: string;
}
export const DEMO = units as unknown as DemoUnits;

export const TIMELINE: TimelineResponse = { start: "2026-07-01", end: "2026-09-30", steps: ["day", "week", "month"], asOf: "2026-10-01T05:30:00Z" };
const SURGE_FROM = "2026-09-10";

export const LAYERS: MapLayerDef[] = [
  {
    id: "mpox",
    label: "Mpox",
    indicators: [
      { id: "mpox-cases", label: "Cas suspects de mpox", unit: "cas", kind: "count" },
      { id: "mpox-positivity", label: "Taux de positivité", unit: "%", kind: "rate", classification: { method: "equal", classes: 5 } },
    ],
  },
  {
    id: "mobility",
    label: "Déplacements",
    indicators: [{ id: "flows-entries", label: "Entrées de voyageurs", unit: "voyageurs", kind: "count", levels: ["region", "district"], flow: "in" }],
  },
];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

function daysIn(step: TimeStep): number {
  return step === "day" ? 1 : step === "week" ? 7 : 30;
}

/** Deterministic value of a district for a period. */
export function districtValue(code: string, indicatorId: string, day: string, step: TimeStep): number | null {
  const r = hash(`${code}|${indicatorId}`);
  if (r < 0.08) return null; // a few districts without data
  const dayIndex = (parseDate(day).getTime() - parseDate(TIMELINE.start).getTime()) / 86_400_000;
  const wave = 1 + 0.35 * Math.sin(dayIndex / 9 + r * 6);
  let v = (4 + r * 60) * wave * daysIn(step);
  if (code === DEMO.alertDistrictCode && day >= SURGE_FROM) v *= 5;
  if (indicatorId === "mpox-positivity") return Math.min(60, Math.round((v / daysIn(step)) * 0.4 * 10) / 10);
  return Math.round(v);
}

export function thresholdFor(indicatorId: string): number {
  return indicatorId === "mpox-positivity" ? 25 : 400;
}

function regionOf(code: string): string | undefined {
  return DEMO.districts.find((d) => d.code === code)?.regionCode;
}

function breakdownFor(code: string, value: number | null): StateBreakdown {
  if (value === null) return {};
  const total = Math.max(1, Math.round(value * 1.2));
  const r = hash(`${code}|state`);
  const provisional = Math.round(total * (0.2 + r * 0.4));
  const underReview = Math.round(total * 0.1);
  const validated = Math.max(0, total - provisional - underReview - 2);
  return { provisional, under_review: underReview, validated, published: 2 };
}

function sumBreakdown(list: StateBreakdown[]): StateBreakdown {
  const out: StateBreakdown = {};
  for (const b of list) for (const [k, n] of Object.entries(b)) out[k as DataState] = (out[k as DataState] ?? 0) + (n ?? 0);
  return out;
}

function dominant(b: StateBreakdown): DataState | undefined {
  const entries = Object.entries(b).sort((a, c) => (c[1] ?? 0) - (a[1] ?? 0));
  return entries[0]?.[0] as DataState | undefined;
}

export function choropleth(p: DataParams & { level: AdminLevel }): ChoroplethResponse {
  const threshold = thresholdFor(p.indicatorId);
  const make = (code: string, value: number | null, bd: StateBreakdown, critical: boolean): ChoroplethItem => {
    const total = Object.values(bd).reduce((s, n) => s + (n ?? 0), 0);
    const open = (bd.provisional ?? 0) + (bd.under_review ?? 0) + (bd.ingested ?? 0);
    const breached = value !== null && value >= threshold * (p.indicatorId === "mpox-positivity" ? 1 : daysIn(p.step) / 7);
    return {
      unitCode: code,
      value,
      thresholdBreached: breached,
      alertCount: breached ? 1 : 0,
      alertSeverity: breached && critical ? "critical" : breached ? "warning" : undefined,
      state: dominant(bd),
      provisionalShare: total ? open / total : 0,
    };
  };
  let items: ChoroplethItem[];
  const bds = new Map<string, StateBreakdown>();
  if (p.level === "region") {
    items = DEMO.regions.map((r) => {
      const kids = DEMO.districts.filter((d) => d.regionCode === r.code);
      const values = kids.map((d) => districtValue(d.code, p.indicatorId, p.day, p.step));
      const known = kids.length ? values.filter((v): v is number => v !== null) : [];
      const raw = kids.length ? null : districtValue(r.code, p.indicatorId, p.day, p.step);
      const own = raw === null ? null : Math.round(raw / 4);
      const value = own !== null ? own : known.length ? (p.indicatorId === "mpox-positivity" ? Math.round((known.reduce((s, v) => s + v, 0) / known.length) * 10) / 10 : known.reduce((s, v) => s + v, 0)) : null;
      const bd = sumBreakdown(kids.map((d, i) => breakdownFor(d.code, values[i] ?? null)));
      bds.set(r.code, bd);
      return make(r.code, value, bd, false);
    });
  } else {
    items = DEMO.districts.map((d) => {
      const value = districtValue(d.code, p.indicatorId, p.day, p.step);
      const bd = breakdownFor(d.code, value);
      bds.set(d.code, bd);
      return make(d.code, value, bd, d.code === DEMO.alertDistrictCode);
    });
  }
  return {
    indicatorId: p.indicatorId,
    unit: p.indicatorId === "mpox-positivity" ? "%" : "cas",
    level: p.level,
    day: p.day,
    items,
    asOf: TIMELINE.asOf,
    stateBreakdown: sumBreakdown([...bds.values()]),
  };
}

/** Shapes of the four demonstration points (airport, bus station, two ports). */
const SITE_SYMBOLS: SiteSymbol[] = ["airport", "bus", "port", "port"];

/** Daily entries of the flows indicator (histogram of the slider) and one active alert. */
export function flowTimeline(indicatorId: string): TimelineResponse {
  if (indicatorId !== "flows-entries") return TIMELINE;
  const days = Math.round((parseDate(TIMELINE.end).getTime() - parseDate(TIMELINE.start).getTime()) / 86_400_000) + 1;
  const valueByPeriod = Array.from({ length: days }, (_, i) => {
    const date = toIso(new Date(parseDate(TIMELINE.start).getTime() + i * 86_400_000));
    return { date, value: Math.round(120 + 60 * Math.sin(i / 6) + hash(date) * 40) };
  });
  return { ...TIMELINE, valueByPeriod, alerts: [{ date: "2026-09-12", count: 1, critical: 1 }] };
}

/**
 * Origin-destination pairs (GET /map/flows): a few units towards (in) or from (out) the four points, one pair below the
 * minimal cell size, "other countries" apart, a fixed scale over the period.
 */
export function flows(p: FlowParams): FlowsResponse {
  const units = p.level === "region" ? DEMO.regions.map((r) => r.code) : DEMO.districts.map((d) => d.code);
  const days = daysIn(p.step);
  const pick = units.filter((code) => hash(`${code}|flow|${p.direction}`) > 0.55).slice(0, 6);
  const value = (code: string, siteId: string, day: string) => Math.round(hash(`${code}|${siteId}|${p.direction}`) * 40 * days * (1 + 0.2 * Math.sin(parseDate(day).getTime() / 86_400_000 / 5)));
  const previousDay = toIso(new Date(parseDate(p.day).getTime() - days * 86_400_000));
  const items = pick.flatMap((code, i) =>
    DEMO.sites.slice(0, 2 + (i % 3)).map((s) => {
      const v = value(code, s.id, p.day);
      const suppressed = v > 0 && v < 5;
      return {
        originCode: p.direction === "in" ? code : null,
        destCode: p.direction === "out" ? code : null,
        siteId: s.id,
        name: code,
        value: suppressed ? null : v,
        previousValue: value(code, s.id, previousDay),
        suppressed,
      };
    }),
  );
  const abroadValue = 12 * days;
  const total = items.reduce((a, i) => a + (i.value ?? 0), 0) + abroadValue;
  return {
    direction: p.direction,
    level: p.level,
    indicatorId: p.direction === "in" ? "flows-entries" : null,
    from: p.day,
    to: p.day,
    previousFrom: previousDay,
    previousTo: previousDay,
    items,
    abroad: [{ key: "MG-AUTRES-PAYS", label: "Autres pays", anchor: [43.4, -12.9], value: abroadValue, previousValue: 10 * days, suppressed: false }],
    unplaced: 0,
    total,
    previousTotal: Math.round(total * 0.9),
    scaleMax: 40 * 7 * 1.2,
    minCount: 5,
    asOf: TIMELINE.asOf,
    provisionalShare: 0.3,
  };
}

export function symbols(p: DataParams): SymbolsResponse {
  const threshold = thresholdFor(p.indicatorId);
  return {
    indicatorId: p.indicatorId,
    unit: "cas",
    day: p.day,
    asOf: TIMELINE.asOf,
    items: DEMO.sites.map((s, i) => {
      const share = hash(`${s.id}|share`);
      const value = Math.round((3 + hash(`${s.id}|${p.indicatorId}`) * 40) * daysIn(p.step) * (s.unitCode === DEMO.alertDistrictCode && p.day >= SURGE_FROM ? 4 : 1));
      const breached = s.unitCode === DEMO.alertDistrictCode && p.day >= SURGE_FROM && value >= threshold / 3;
      return {
        siteId: s.id,
        name: s.name,
        symbol: SITE_SYMBOLS[i % SITE_SYMBOLS.length],
        unitCode: s.unitCode,
        lon: s.lon,
        lat: s.lat,
        value: p.indicatorId === "mpox-positivity" ? Math.min(60, Math.round(value / 4)) : value,
        provisionalShare: share,
        alertCount: breached ? 1 : 0,
        alertSeverity: breached ? "critical" : undefined,
      };
    }),
  };
}

function periodDates(day: string, step: TimeStep, count: number): string[] {
  const out: string[] = [];
  const d = parseDate(day);
  for (let i = count - 1; i >= 0; i--) {
    const t = new Date(d.getTime() - i * daysIn(step) * 86_400_000);
    out.push(toIso(t));
  }
  return out.filter((x) => x >= TIMELINE.start);
}

export function detail(kind: "unit" | "site", code: string, p: DataParams & { level?: AdminLevel }): DetailResponse | null {
  const indicator = LAYERS.flatMap((l) => l.indicators).find((i) => i.id === p.indicatorId);
  if (!indicator) return null;
  const meta = { id: indicator.id, label: indicator.label, unit: indicator.unit, kind: indicator.kind };
  const valueOf = (day: string): number | null => {
    if (kind === "site") {
      const site = DEMO.sites.find((s) => s.id === code);
      if (!site) return null;
      return symbols({ ...p, day }).items.find((i) => i.siteId === code)?.value ?? null;
    }
    return choropleth({ ...p, level: p.level ?? "district", day }).items.find((i) => i.unitCode === code)?.value ?? null;
  };
  const name =
    kind === "site"
      ? DEMO.sites.find((s) => s.id === code)?.name
      : (DEMO.districts.find((d) => d.code === code) ?? DEMO.regions.find((r) => r.code === code))?.name;
  if (!name) return null;
  const dates = periodDates(p.day, p.step, 14);
  const trend = dates.map((date) => ({ date, value: valueOf(date) ?? 0 }));
  const value = valueOf(p.day);
  const bd = kind === "unit" && regionOf(code) !== undefined ? breakdownFor(code, value) : kind === "unit" ? choropleth({ ...p, level: "region" }).stateBreakdown : breakdownFor(code, value);
  const records = Object.values(bd).reduce((s, n) => s + (n ?? 0), 0);
  const breached = value !== null && value >= thresholdFor(p.indicatorId);
  return {
    kind,
    code,
    name,
    level: kind === "unit" ? (p.level ?? "district") : undefined,
    indicator: meta,
    value,
    trend,
    latest: trend
      .slice(-5)
      .reverse()
      .map((t) => ({ at: `${t.date}T12:00:00Z`, label: indicator.label, value: t.value })),
    recordCount: records,
    stateBreakdown: bd,
    lastUpdate: TIMELINE.asOf,
    alerts: { count: breached ? 1 : 0, critical: breached && code === DEMO.alertDistrictCode ? 1 : 0 },
    minCount: 5,
    siteHref: kind === "site" ? `/monitoring-points/${code}` : undefined,
    ...(kind === "site" ? { lastSubmissionAt: `${p.day}T09:30:00Z`, silentAfterHours: 48 } : {}),
  };
}
