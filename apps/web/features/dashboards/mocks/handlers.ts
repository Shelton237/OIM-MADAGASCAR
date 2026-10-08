import { http, HttpResponse, type RequestHandler } from "msw";
import {
  AS_OF,
  BAR_BY_SITE,
  FORMS,
  FORM_FIELDS,
  INDICATORS,
  KEY_FIGURE,
  SITES,
  SURVEY_QUESTIONS,
  TABLE_RESULT,
  TIME_SERIES,
  UNITS,
  buildDashboard,
} from "./fixtures";
import { DEMO_INDICATORS, demoDashboard, demoQuery } from "./demo";
import { fmpDemoHandlers } from "./demo-fmp";
import { fmsDemoHandlers } from "./demo-fms";
import type { DashboardConfig } from "../types";

/**
 * MSW handlers for the dashboards feature, conforming to the proposals of docs/design/01 to 03 until
 * docs/api/analytics.md is published. Used by the tests; `dashboardsHandlers()` returns a fresh in-memory store.
 */
/** Plain text of a localized label (the ingestion API serves the form name as a string). */
const localizedText = (l: unknown): string => (typeof l === "string" ? l : ((l as Record<string, string>).fr ?? ""));

export function dashboardsHandlers(initial: DashboardConfig[] = [buildDashboard()]): RequestHandler[] {
  const store = new Map(initial.map((d) => [d.id, d]));
  let seq = 100;

  return [
    // Shell endpoint read by the provisional banner; no custom text in tests.
    http.get("*/api/core/settings/disclaimer", () => HttpResponse.json({ text: {} })),
    http.get("*/api/analytics/indicators", () => HttpResponse.json({ items: INDICATORS })),
    http.get("*/api/analytics/sites", () => HttpResponse.json({ items: SITES })),
    http.get("*/api/ingestion/units", () =>
      HttpResponse.json({
        items: UNITS.map((u) => ({ id: u.id, level: u.level, parentId: u.parentId ?? null, name: u.name, nationalCode: u.code, iomCode: null, status: "active" })),
        total: UNITS.length,
      }),
    ),
    http.get("*/api/ingestion/forms", () =>
      HttpResponse.json({
        items: FORMS.map((f) => ({ id: `uuid-${f.id}`, assetUid: f.id, name: localizedText(f.name), versions: [{ number: Number((f.version ?? "v1").slice(1)) }] })),
      }),
    ),
    http.get("*/api/ingestion/forms/:id/schema", () =>
      HttpResponse.json({
        versionId: "v",
        fields: FORM_FIELDS.map((f) => ({ path: f.key, name: f.key, kind: "question", type: f.type, dataType: f.type, label: f.label, choiceList: f.choices ? f.key : null })),
        choices: FORM_FIELDS.flatMap((f) => (f.choices ?? []).map((c) => ({ listName: f.key, name: c.key, label: c.label }))),
      }),
    ),

    http.get("*/api/analytics/query", ({ request }) => {
      const p = new URL(request.url).searchParams;
      const group = p.get("groupBy");
      if (group === "time") return HttpResponse.json(TIME_SERIES);
      if (group === "site") return HttpResponse.json(p.get("indicatorId") === "ind-table" ? TABLE_RESULT : BAR_BY_SITE);
      return HttpResponse.json(KEY_FIGURE);
    }),
    http.get("*/api/analytics/records", () =>
      HttpResponse.json({
        columns: [
          { key: "date", label: "Date" },
          { key: "count", label: "Count", numeric: true },
        ],
        rows: [{ date: "2026-03-01", count: 12 }],
        total: 1,
        asOf: AS_OF,
      }),
    ),
    http.get("*/api/analytics/export", () => new HttpResponse("a,b\n1,2\n", { headers: { "content-type": "text/csv" } })),

    http.get("*/api/analytics/dashboards", () =>
      HttpResponse.json({
        items: [...store.values()].map(({ widgets: _w, filters: _f, description: _d, ...summary }) => summary),
      }),
    ),
    http.get("*/api/analytics/dashboards/:id", ({ params }) => {
      const found = store.get(String(params.id));
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
    http.post("*/api/analytics/dashboards", async ({ request }) => {
      const body = (await request.json()) as Partial<DashboardConfig>;
      const created = buildDashboard({ ...body, id: `d${++seq}`, isDefault: false, ownerId: "22222222-2222-4222-8222-222222222222" });
      store.set(created.id, created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.put("*/api/analytics/dashboards/:id", async ({ request, params }) => {
      const current = store.get(String(params.id));
      if (!current) return HttpResponse.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
      const updated = { ...current, ...((await request.json()) as Partial<DashboardConfig>) };
      store.set(updated.id, updated);
      return HttpResponse.json(updated);
    }),
    http.delete("*/api/analytics/dashboards/:id", ({ params }) => {
      store.delete(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),

    // Monitoring points (docs/design/02)
    http.get("*/api/analytics/site-summary", () =>
      HttpResponse.json({ zone: { fr: "Zone test", en: "Test zone" }, activeSites: 2, enumeratorCount: 6, supervisorCount: 1 }),
    ),
    http.get("*/api/analytics/sites/:id/kpis", () =>
      HttpResponse.json({ asOf: AS_OF, provisionalShare: 0.2, dailyAverageObserved: 250, entriesTotal: 3959, exitsTotal: 2800, entriesShare: 59 }),
    ),
    http.get("*/api/analytics/sites/:id/meta", () =>
      HttpResponse.json({
        description: { fr: "Point de test", en: "Test point" },
        forms: [{ name: "FMR", version: "v3" }],
        collectionSchedule: "8 h - 17 h",
        lastSubmissionAt: "2026-03-14T08:00:00Z",
        silentAfterHours: 24,
        unresolvedLabelCount: 1,
      }),
    ),
    http.get("*/api/analytics/sites/:id/origins", () =>
      HttpResponse.json({
        asOf: AS_OF,
        provisionalShare: 0,
        base: 153,
        rows: [
          { key: "o1", label: "Région Alpha", count: 90, share: 59 },
          { key: "o2", label: "Région Beta", count: null, share: null, suppressed: true },
        ],
      }),
    ),
    http.get("*/api/analytics/sites/:id/destinations", () =>
      HttpResponse.json({ asOf: AS_OF, provisionalShare: 0, base: 0, rows: [] }),
    ),
    http.get("*/api/analytics/sites/:id/profile", () =>
      HttpResponse.json({
        asOf: AS_OF,
        provisionalShare: 0,
        base: 20,
        directionShare: { entries: 58, exits: 42 },
        sexShare: { female: 40, male: 60, base: 20 },
        femaleShareByAgeBand: [{ key: "30p", label: "30 ans et plus", female: 38, male: 62, base: 20 }],
        transportModes: [{ key: "bus", label: "Bus", count: 12, share: 60 }],
      }),
    ),
    http.get("*/api/analytics/series", () => HttpResponse.json({ asOf: AS_OF, provisionalShare: 0.2, series: TIME_SERIES.series })),

    http.get("*/api/analytics/survey", () => HttpResponse.json({ items: [{ formId: "f1", name: { fr: "Enquête test", en: "Test survey" } }] })),
    http.get("*/api/analytics/survey/:id/summary", () =>
      HttpResponse.json({ form: { name: { fr: "Enquête test", en: "Test survey" } }, respondentCount: 120, asOf: AS_OF, provisionalShare: 0.1 }),
    ),
    http.get("*/api/analytics/survey/:id/questions", () => HttpResponse.json({ items: SURVEY_QUESTIONS })),
  ];
}

/** Handlers answering like the demonstration project: default dashboard of 18 widgets, figures of the capture. */
export function demoHandlers(): RequestHandler[] {
  return [
    http.get("*/api/analytics/indicators", () => HttpResponse.json({ items: DEMO_INDICATORS })),
    http.get("*/api/analytics/query", ({ request }) => HttpResponse.json(demoQuery(new URL(request.url).searchParams))),
    ...fmpDemoHandlers(),
    ...fmsDemoHandlers(),
    http.get("*/api/analytics/alerts", () => HttpResponse.json({ items: [], total: 2, counts: { open: 2, acknowledged: 0, critical: 1 } })),
    ...dashboardsHandlers([demoDashboard()]),
  ];
}
