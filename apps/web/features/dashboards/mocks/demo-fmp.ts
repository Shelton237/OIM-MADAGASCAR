import { http, HttpResponse, type RequestHandler } from "msw";
import type { Site } from "../types";
import { DEMO_AS_OF } from "./demo";

/**
 * Synthetic answers of the monitoring points endpoints for the demonstration project (docs/api/analytics.md):
 * the figures of docs/design/mockups/points-de-suivi.png for the airport. No real data.
 */
export const DEMO_SITES: Site[] = [
  { id: "air", shortName: "Aéroport", name: { fr: "Aéroport Philbert Tsiranana", en: "Philbert Tsiranana Airport" }, type: "air", status: "active" },
  { id: "aranta", shortName: "Parcage Aranta", name: { fr: "Parcage Aranta", en: "Aranta car park" }, type: "road", status: "active" },
  { id: "port", shortName: "Port Be", name: { fr: "Port Be", en: "Port Be" }, type: "sea", status: "active" },
  { id: "quai", shortName: "Quai Orange", name: { fr: "Quai Orange", en: "Quai Orange" }, type: "sea", status: "active" },
] as Site[];

function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** 92 days from 2026-03-02 with a spike on the 15th day, the way a real round looks. */
function dailySeries() {
  const rnd = noise(11);
  const days = Array.from({ length: 92 }, (_, i) => new Date(Date.UTC(2026, 2, 2 + i)).toISOString().slice(0, 10));
  const make = (mean: number) => days.map((x, i) => ({ x, y: Math.max(8, Math.round(i === 14 ? 127 : mean * (0.45 + rnd() * 1.1))) }));
  return [
    { key: "entries", label: { fr: "Entrées", en: "Entries" }, points: make(46) },
    { key: "exits", label: { fr: "Sorties", en: "Exits" }, points: make(32) },
  ];
}

const row = (key: string, fr: string, en: string, count: number, share: number) => ({ key, label: { fr, en }, count, share });

export function fmpDemoHandlers(now: Date = new Date()): RequestHandler[] {
  const stamp = { asOf: DEMO_AS_OF, provisionalShare: 0, minCount: 5 };
  return [
    http.get("*/api/analytics/sites", () => HttpResponse.json({ items: DEMO_SITES })),
    http.get("*/api/analytics/site-summary", () =>
      HttpResponse.json({ zone: "Mahajanga · Boeny", activeSites: 4, enumeratorCount: 6, supervisorCount: 1 }),
    ),
    http.get("*/api/analytics/sites/:id/kpis", () =>
      HttpResponse.json({ ...stamp, dailyAverageObserved: 124, entriesTotal: 3959, exitsTotal: 2905, entriesShare: 58 }),
    ),
    http.get("*/api/analytics/sites/:id/meta", () =>
      HttpResponse.json({
        description: {
          fr: "Observe les flux aériens quittant Mahajanga vers Mayotte puis les pays européens. Un enquêteur et un superviseur.",
          en: "Observes the air flows leaving Mahajanga for Mayotte and then European countries. One enumerator and one supervisor.",
        },
        forms: [
          { name: "FMR", version: "v3" },
          { name: "FMS", version: "v3" },
        ],
        collectionSchedule: { fr: "Quotidienne, 8 h - 17 h", en: "Daily, 8 am - 5 pm" },
        lastSubmissionAt: new Date(now.getTime() - 6 * 60_000).toISOString(),
        silentAfterHours: 48,
        unresolvedLabelCount: 0,
      }),
    ),
    http.get("*/api/analytics/sites/:id/origins", () =>
      HttpResponse.json({
        ...stamp,
        base: 153,
        rows: [
          row("analamanga", "Analamanga", "Analamanga", 51, 33),
          row("boeny", "Boeny", "Boeny", 70, 46),
          row("sofia", "Sofia", "Sofia", 1, 1),
          row("other", "Autres pays", "Other countries", 31, 20),
        ],
      }),
    ),
    http.get("*/api/analytics/sites/:id/destinations", () =>
      HttpResponse.json({
        ...stamp,
        base: 153,
        rows: [
          row("analamanga", "Analamanga", "Analamanga", 39, 25),
          row("boeny", "Boeny", "Boeny", 86, 56),
          row("other", "Autres pays", "Other countries", 28, 18),
        ],
      }),
    ),
    http.get("*/api/analytics/sites/:id/profile", () =>
      HttpResponse.json({
        ...stamp,
        base: 153,
        directionShare: { entries: 58, exits: 42 },
        sexShare: { female: 39, male: 61, base: 153 },
        femaleShareByAgeBand: [
          { key: "30_plus", label: { fr: "30 ans et plus", en: "30 years and over" }, female: 38, male: 62, base: 138 },
          { key: "15_30", label: { fr: "15 - 30 ans", en: "15 - 30 years" }, female: 50, male: 50, base: 15 },
        ],
        transportModes: [row("plane", "Avion", "Plane", 153, 100)],
      }),
    ),
    http.get("*/api/analytics/series", () => HttpResponse.json({ ...stamp, series: dailySeries() })),
  ];
}
