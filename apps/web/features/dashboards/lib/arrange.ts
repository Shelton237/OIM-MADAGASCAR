import type { Indicator, WidgetConfig } from "../types";

/**
 * Presentation of the default dashboard (docs/design/mockups/dashboard.png). The stored composition stays a flat list
 * of library widgets (the API contract is unchanged); this module only recognises which widgets play which role from the
 * code of their indicator, so the screen can group them into the blocks of the reference design. Widgets that play no
 * role are returned in `rest` and drawn in the ordinary grid.
 */
export const ROLE_CODES = {
  observed: "observed",
  interviews: "interviews",
  entries: "entries",
  exits: "exits",
  activePoints: "active_points",
  openAlerts: "open_alerts",
  origin: "origin_regions",
  flows: "flow_direction",
  direction: "interview_direction",
  demographic: "age_sex",
  transport: "transport_modes",
  sex: "sex",
} as const;

export const QUALITY_CODES = ["completeness", "timeliness", "duplicates", "unresolved_locations"] as const;

export interface Arrangement {
  /** Key figures of the top row, in stored order. */
  strip: WidgetConfig[];
  /** Key figures narrowed to the last day, shown in the national panel. */
  day?: WidgetConfig;
  dayEntries?: WidgetConfig;
  map?: WidgetConfig;
  origin?: WidgetConfig;
  quality: WidgetConfig[];
  flows?: WidgetConfig;
  direction?: WidgetConfig;
  demographic?: WidgetConfig;
  transport?: WidgetConfig;
  rest: WidgetConfig[];
}

export function indicatorCode(widget: Pick<WidgetConfig, "indicatorId">, indicators: readonly Indicator[]): string | undefined {
  if (!widget.indicatorId) return undefined;
  return indicators.find((i) => i.id === widget.indicatorId || i.code === widget.indicatorId)?.code;
}

export function arrange(widgets: readonly WidgetConfig[], indicators: readonly Indicator[]): Arrangement {
  const out: Arrangement = { strip: [], quality: [], rest: [] };
  for (const w of widgets) {
    const code = indicatorCode(w, indicators);
    const narrowed = w.filters.period !== undefined;
    if (w.type === "map" && !out.map) out.map = w;
    else if (w.type === "keyFigure" && code && (QUALITY_CODES as readonly string[]).includes(code)) out.quality.push(w);
    else if (w.type === "keyFigure" && narrowed && code === ROLE_CODES.observed && !out.day) out.day = w;
    else if (w.type === "keyFigure" && narrowed && code === ROLE_CODES.entries && !out.dayEntries) out.dayEntries = w;
    else if (w.type === "keyFigure" && !narrowed) out.strip.push(w);
    else if (w.type === "bar" && code === ROLE_CODES.origin && !out.origin) out.origin = w;
    else if ((w.type === "stackedBar" || w.type === "timeSeries") && code === ROLE_CODES.flows && !out.flows) out.flows = w;
    else if (w.type === "donut" && code === ROLE_CODES.direction && !out.direction) out.direction = w;
    else if (w.type === "bar" && code === ROLE_CODES.demographic && !out.demographic) out.demographic = w;
    else if (w.type === "bar" && code === ROLE_CODES.transport && !out.transport) out.transport = w;
    else out.rest.push(w);
  }
  return out;
}

/** Key figures kept on the summary dashboard, in this order; the others are read on the detailed screens. */
export const ESSENTIAL_CODES = [ROLE_CODES.observed, ROLE_CODES.activePoints, ROLE_CODES.interviews, ROLE_CODES.openAlerts] as const;

/**
 * Essential key figures of a composition: those of the roles above when the project has them, completed in stored
 * order up to four. A project whose indicators carry other codes keeps its first four figures.
 */
export function essentialStrip(a: Arrangement, indicators: readonly Indicator[]): WidgetConfig[] {
  const byRole = ESSENTIAL_CODES.map((code) => a.strip.find((w) => indicatorCode(w, indicators) === code)).filter((w): w is WidgetConfig => Boolean(w));
  const others = a.strip.filter((w) => !byRole.includes(w));
  return [...byRole, ...others].slice(0, 4);
}

/** True when the composition holds enough of the reference blocks to deserve the reference layout. */
export function isReferenceLayout(a: Arrangement): boolean {
  const blocks = [a.strip.length > 0, Boolean(a.map), Boolean(a.day ?? a.origin), a.quality.length > 0, Boolean(a.flows), Boolean(a.direction ?? a.demographic ?? a.transport)];
  return blocks.filter(Boolean).length >= 3;
}

export interface AgeBandSplit {
  key: string;
  label: string;
  female: number;
  male: number;
}

/** Splits a sex x age breakdown ("female_15_30", "male_15_30"...) into one female/male pair per age band, in data order. */
export function splitBySex(points: readonly { x: string; label?: string; y: number | null }[]): AgeBandSplit[] {
  const bands = new Map<string, AgeBandSplit>();
  for (const p of points) {
    const m = /^(female|male|f|m)_(.+)$/.exec(p.x);
    if (!m || p.y === null) continue;
    const band = m[2] as string;
    const entry = bands.get(band) ?? { key: band, label: bandLabel(p.label, band), female: 0, male: 0 };
    if (m[1] === "female" || m[1] === "f") entry.female += p.y;
    else entry.male += p.y;
    bands.set(band, entry);
  }
  return [...bands.values()];
}

/** "Femmes, 15 - 30 ans" gives "15 - 30 ans"; without a comma the raw band key is shown. */
function bandLabel(label: string | undefined, key: string): string {
  if (!label) return key;
  const i = label.indexOf(",");
  return i >= 0 ? label.slice(i + 1).trim() : label;
}
