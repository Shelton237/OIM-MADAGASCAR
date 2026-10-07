import type {
  AdminLevel,
  ChoroplethResponse,
  DataParams,
  DetailResponse,
  MapDataSource,
  MapLayerDef,
  SymbolsResponse,
  TimelineResponse,
} from "./types";

/** Paths follow the proposals of docs/design/01-dashboard.md section 3; adjust here once docs/api/analytics.md is published. */
const BASE = "/api/analytics";

export class MapApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "MapApiError";
  }
}

type Query = Record<string, string | number | boolean | undefined>;

async function get<T>(path: string, query: Query, signal?: AbortSignal): Promise<T> {
  const url = new URL(`${BASE}${path}`, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const res = await fetch(`${url.pathname}${url.search}`, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store", signal });
  if (!res.ok) throw new MapApiError(res.status, res.statusText || "Request failed");
  return (await res.json()) as T;
}

function dataQuery(p: DataParams, projectId?: string): Query {
  return { projectId, indicator: p.indicatorId, day: p.day, step: p.step, validatedOnly: p.validatedOnly ? 1 : undefined };
}

export function createHttpMapDataSource(options: { projectId?: string } = {}): MapDataSource {
  const pid = options.projectId;
  return {
    getLayers: (signal) => get<MapLayerDef[]>("/map/layers", { projectId: pid }, signal),
    getTimeline: (indicatorId, signal) => get<TimelineResponse>("/map/timeline", { projectId: pid, indicator: indicatorId }, signal),
    getChoropleth: (p, signal) => get<ChoroplethResponse>("/map/choropleth", { ...dataQuery(p, pid), level: p.level }, signal),
    getSymbols: (p, signal) => get<SymbolsResponse>("/map/symbols", dataQuery(p, pid), signal),
    getUnitDetail: (code, p: DataParams & { level: AdminLevel }, signal) =>
      get<DetailResponse>(`/unit/${encodeURIComponent(code)}`, { ...dataQuery(p, pid), level: p.level }, signal),
    getSiteDetail: (id, p, signal) => get<DetailResponse>(`/site/${encodeURIComponent(id)}`, dataQuery(p, pid), signal),
  };
}
