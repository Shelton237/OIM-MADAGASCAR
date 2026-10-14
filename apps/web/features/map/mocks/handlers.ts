import { http, HttpResponse } from "msw";
import type { AdminLevel, DataParams, FlowDirection, TimeStep } from "../api/types";
import { LAYERS, TIMELINE, choropleth, detail, flowTimeline, flows, symbols } from "./fixtures";

/** MSW handlers for the map endpoints (paths: docs/api/analytics.md, section "Carte"). Used by tests only. */
function params(url: URL): DataParams & { level: AdminLevel } {
  const q = url.searchParams;
  return {
    indicatorId: q.get("indicator") ?? "mpox-cases",
    day: q.get("day") ?? TIMELINE.start,
    step: (q.get("step") as TimeStep | null) ?? "day",
    validatedOnly: q.get("validatedOnly") === "1",
    level: (q.get("level") as AdminLevel | null) ?? "district",
  };
}

export const mapHandlers = [
  http.get("*/api/analytics/map/layers", () => HttpResponse.json(LAYERS)),
  http.get("*/api/analytics/map/timeline", ({ request }) => HttpResponse.json(flowTimeline(new URL(request.url).searchParams.get("indicator") ?? ""))),
  http.get("*/api/analytics/map/flows", ({ request }) => {
    const q = new URL(request.url).searchParams;
    return HttpResponse.json(
      flows({
        day: q.get("day") ?? TIMELINE.end,
        step: (q.get("step") as TimeStep | null) ?? "day",
        level: (q.get("level") as AdminLevel | null) ?? "region",
        direction: (q.get("direction") as FlowDirection | null) ?? "in",
        validatedOnly: q.get("validatedOnly") === "1",
      }),
    );
  }),
  http.get("*/api/analytics/map/choropleth", ({ request }) => HttpResponse.json(choropleth(params(new URL(request.url))))),
  http.get("*/api/analytics/map/symbols", ({ request }) => HttpResponse.json(symbols(params(new URL(request.url))))),
  http.get("*/api/analytics/unit/:code", ({ request, params: route }) => {
    const found = detail("unit", String(route.code), params(new URL(request.url)));
    return found ? HttpResponse.json(found) : HttpResponse.json({ error: { code: "not_found" } }, { status: 404 });
  }),
  http.get("*/api/analytics/site/:id", ({ request, params: route }) => {
    const found = detail("site", String(route.id), params(new URL(request.url)));
    return found ? HttpResponse.json(found) : HttpResponse.json({ error: { code: "not_found" } }, { status: 404 });
  }),
];
