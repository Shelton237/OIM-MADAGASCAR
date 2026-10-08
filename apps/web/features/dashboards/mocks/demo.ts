import type { DashboardConfig, Indicator, QueryResult, WidgetConfig } from "../types";
import { AS_OF, PROJECT_ID } from "./fixtures";

/**
 * Synthetic dataset that reproduces the figures of docs/design/mockups/dashboard.png and the default dashboard of the
 * demonstration project (docs/ops/demo-data.md). Used by tests and by the visual check; no real data.
 */
export const DEMO_AS_OF = "2026-06-02T09:54:00Z";
const FROM = "2026-03-02";
const TO = "2026-06-02";

const CODES: [string, { fr: string; en: string }, string | null][] = [
  ["observed", { fr: "Voyageurs observés", en: "Travellers observed" }, null],
  ["interviews", { fr: "Entretiens réalisés", en: "Interviews carried out" }, null],
  ["entries", { fr: "Entrées", en: "Entries" }, null],
  ["exits", { fr: "Sorties", en: "Exits" }, null],
  ["active_points", { fr: "Points de suivi actifs", en: "Active monitoring points" }, null],
  ["open_alerts", { fr: "Alertes ouvertes", en: "Open alerts" }, null],
  ["completeness", { fr: "Complétude", en: "Completeness" }, "%"],
  ["timeliness", { fr: "Promptitude (moins de 24 h)", en: "Timeliness (under 24 h)" }, "%"],
  ["duplicates", { fr: "Doublons détectés", en: "Duplicates detected" }, null],
  ["unresolved_locations", { fr: "Lieux non résolus", en: "Unresolved places" }, null],
  ["origin_regions", { fr: "Principales régions d'origine", en: "Main regions of origin" }, null],
  ["flow_direction", { fr: "Flux enregistrés", en: "Recorded flows" }, null],
  ["interview_direction", { fr: "Direction des flux", en: "Direction of flows" }, null],
  ["sex", { fr: "Sexe des voyageurs interrogés", en: "Sex of interviewed travellers" }, null],
  ["age_sex", { fr: "Profil démographique", en: "Demographic profile" }, null],
  ["transport_modes", { fr: "Méthodes de transport", en: "Transport methods" }, null],
];

export const DEMO_INDICATORS: Indicator[] = CODES.map(([code, label, unit]) => ({ id: `ind-${code}`, code, label, unit }));

const code = (id: string | null) => (id ?? "").replace(/^ind-/, "");

/** Deterministic pseudo-random sequence (no Math.random: the same screen on every run). */
function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function days(): string[] {
  const out: string[] = [];
  for (let t = Date.UTC(2026, 2, 2); t <= Date.UTC(2026, 5, 2); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Daily entries and exits scaled to the totals of the capture; the last day is 269 and 141. */
function dailyFlows(): { entries: number[]; exits: number[] } {
  const n = days().length;
  const rnd = noise(7);
  const shape = (base: number, total: number) => {
    const raw = Array.from({ length: n }, (_, i) => base * (0.55 + rnd() * 0.9) * (i % 7 === 5 ? 1.35 : 1) * (1 + (i % 30) / 120));
    const k = total / raw.reduce((a, b) => a + b, 0);
    return raw.map((v) => Math.max(20, Math.round(v * k)));
  };
  const entries = shape(1, 24006);
  const exits = shape(1, 10540);
  entries[n - 1] = 269;
  exits[n - 1] = 141;
  return { entries, exits };
}

const FLOWS = dailyFlows();

function wrap(over: Partial<QueryResult>): QueryResult {
  return { asOf: DEMO_AS_OF, provisionalShare: 0.18, minCount: 5, ...over };
}

const label = (fr: string, en: string) => ({ fr, en });

/** Answers GET /query for the indicators of the demonstration dashboard. */
export function demoQuery(p: URLSearchParams): QueryResult {
  const c = code(p.get("indicatorId"));
  const group = p.get("groupBy") ?? "none";
  const oneDay = p.get("from") !== null && p.get("from") === p.get("to");
  if (group === "time") {
    const d = days();
    if (c === "flow_direction")
      return wrap({
        series: [
          { key: "entry", label: label("Entrées", "Entries"), points: d.map((x, i) => ({ x, y: FLOWS.entries[i] ?? 0 })) },
          { key: "exit", label: label("Sorties", "Exits"), points: d.map((x, i) => ({ x, y: FLOWS.exits[i] ?? 0 })) },
        ],
      });
    return wrap({ series: [{ key: c, label: label(c, c), points: d.map((x, i) => ({ x, y: (FLOWS.entries[i] ?? 0) + (FLOWS.exits[i] ?? 0) })) }] });
  }
  if (group === "field") {
    const pts = (rows: [string, string, string, number][]) =>
      wrap({ series: [{ key: c, label: label(c, c), points: rows.map(([x, fr, en, y]) => ({ x, label: label(fr, en), y })) }] });
    if (c === "origin_regions")
      return pts([
        ["boeny", "Boeny", "Boeny", 13203],
        ["analamanga", "Analamanga", "Analamanga", 7202],
        ["diana", "Diana", "Diana", 1680],
        ["melaky", "Melaky", "Melaky", 720],
        ["other_regions", "Autres régions", "Other regions", 720],
        ["other_countries", "Autres pays", "Other countries", 481],
      ]);
    if (c === "interview_direction")
      return pts([
        ["entry", "Entrées", "Entries", 1869],
        ["exit", "Sorties", "Exits", 840],
      ]);
    if (c === "sex")
      return pts([
        ["female", "Femmes", "Women", 1157],
        ["male", "Hommes", "Men", 1552],
      ]);
    if (c === "age_sex")
      return pts([
        ["female_15_30", "Femmes, 15 - 30 ans", "Women, 15 - 30 years", 520],
        ["male_15_30", "Hommes, 15 - 30 ans", "Men, 15 - 30 years", 610],
        ["female_30_plus", "Femmes, 30 ans et plus", "Women, 30 years and over", 637],
        ["male_30_plus", "Hommes, 30 ans et plus", "Men, 30 years and over", 880],
      ]);
    return pts([
      ["bus", "Bus / taxi-brousse", "Bus / bush taxi", 1219],
      ["boat", "Bateau", "Boat", 948],
      ["plane", "Avion", "Plane", 298],
      ["moto", "Moto", "Motorbike", 244],
    ]);
  }
  const values: Record<string, number> = {
    observed: oneDay ? 410 : 34546,
    interviews: 2709,
    entries: oneDay ? 269 : 24006,
    exits: oneDay ? 141 : 10540,
    active_points: 4,
    open_alerts: 2,
    completeness: 97.8,
    timeliness: 91.2,
    duplicates: 14,
    unresolved_locations: 11,
  };
  const unit = CODES.find(([k]) => k === c)?.[2] ?? null;
  return wrap({ value: values[c] ?? null, unit, base: values[c], deltaPct: p.get("compareDays") ? -2 : null });
}

function kpi(id: string, title: string, indicator: string, extra: Partial<WidgetConfig> = {}): WidgetConfig {
  return { id, type: "keyFigure", title, layout: { w: 3, h: 1 }, indicatorId: `ind-${indicator}`, groupBy: "none", filters: {}, options: {}, ...extra };
}
const LAST_DAY = { period: { kind: "range" as const, from: TO, to: TO } };

/** The 18 widgets of the default dashboard written by the demonstration seed (packages/db/scripts/demo/config.ts). */
export function demoWidgets(): WidgetConfig[] {
  return [
    kpi("k1", "Voyageurs observés", "observed"),
    kpi("k2", "Entretiens réalisés", "interviews"),
    kpi("k3", "Entrées", "entries", { options: { favourable: "up", compareDays: 7 } }),
    kpi("k4", "Sorties", "exits"),
    kpi("k5", "Points de suivi actifs", "active_points"),
    kpi("k6", "Alertes ouvertes", "open_alerts"),
    kpi("k7", "Mouvements le 02/06", "observed", { filters: LAST_DAY }),
    kpi("k8", "Entrées le 02/06", "entries", { filters: LAST_DAY }),
    { id: "map", type: "map", title: "Carte des flux - Madagascar", layout: { w: 8, h: 3 }, indicatorId: "ind-entries", filters: {}, options: { mapLayer: "entries" } },
    { id: "origin", type: "bar", title: "Principales régions d'origine", layout: { w: 4, h: 3 }, indicatorId: "ind-origin_regions", groupBy: "field", groupField: "origin_group", filters: {}, options: { horizontal: true } },
    kpi("q1", "Complétude", "completeness"),
    kpi("q2", "Promptitude < 24 h", "timeliness"),
    kpi("q3", "Doublons détectés", "duplicates"),
    kpi("q4", "Lieux non résolus", "unresolved_locations"),
    { id: "flows", type: "stackedBar", title: "Flux enregistrés aux points d'entrée", layout: { w: 12, h: 2 }, indicatorId: "ind-flow_direction", groupBy: "time", step: "day", filters: {}, options: {} },
    { id: "dir", type: "donut", title: "Direction des flux", layout: { w: 4, h: 2 }, indicatorId: "ind-interview_direction", groupBy: "field", groupField: "direction", filters: {}, options: {} },
    { id: "demo", type: "bar", title: "Profil démographique", layout: { w: 4, h: 2 }, indicatorId: "ind-age_sex", groupBy: "field", groupField: "age_sex", filters: {}, options: { horizontal: true } },
    { id: "transport", type: "bar", title: "Méthodes de transport", layout: { w: 4, h: 2 }, indicatorId: "ind-transport_modes", groupBy: "field", groupField: "transport_group", filters: {}, options: { horizontal: true } },
  ];
}

export function demoDashboard(over: Partial<DashboardConfig> = {}): DashboardConfig {
  return {
    id: "dd1",
    projectId: PROJECT_ID,
    name: "Tableau par défaut",
    visibility: "project",
    isDefault: true,
    ownerId: "22222222-2222-4222-8222-222222222222",
    updatedAt: AS_OF,
    filters: { period: { kind: "range", from: FROM, to: TO } },
    widgets: demoWidgets(),
    ...over,
  };
}
