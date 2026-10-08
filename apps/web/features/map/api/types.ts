/**
 * Data contracts used by the map. They follow the proposals of docs/design/01-dashboard.md section 3
 * (docs/api/analytics.md does not exist yet); backend-analytics has the final say.
 * Business values (layer, indicator, unit and site names) come from the API, never from message files.
 */
import type * as GeoJSON from "geojson";
import { DATASET_STATES, type DatasetState } from "@mdp/shared";

export type AdminLevel = "region" | "district" | "commune";
export const ADMIN_LEVELS: readonly AdminLevel[] = ["region", "district", "commune"];

/** Workflow states (ids from @mdp/shared, never redefined); labels come from the shared "state" messages. */
export const DATA_STATES = DATASET_STATES;
export type DataState = DatasetState;
export type StateBreakdown = Partial<Record<DataState, number>>;

export type ClassificationMethod = "quantile" | "equal" | "manual";
export interface Classification {
  method: ClassificationMethod;
  /** Number of classes, 3 to 6 (default 6). Ignored for "manual", where it is breaks.length + 1. */
  classes: number;
  /** Inner class boundaries, ascending; only for "manual". */
  breaks?: number[];
}

export interface IndicatorDef {
  id: string;
  label: string;
  unit: string;
  /** "count" values below the minimal cohort size are suppressed (R-NF-13). */
  kind: "count" | "rate";
  classification?: Classification;
  /** Administrative levels for which the indicator is available (defaults to all). */
  levels?: AdminLevel[];
}

/** A thematic layer (R-MP-7): already filtered by the server to the user's project permissions. */
export interface MapLayerDef {
  id: string;
  label: string;
  indicators: IndicatorDef[];
}

export type TimeStep = "day" | "week" | "month";

export interface TimelineResponse {
  /** ISO dates (YYYY-MM-DD), inclusive. */
  start: string;
  end: string;
  /** Steps the server can aggregate; the slider offers these only. */
  steps: TimeStep[];
  valueByPeriod?: { date: string; value: number }[];
  asOf: string;
}

export interface DataParams {
  indicatorId: string;
  /** Start date of the displayed period. */
  day: string;
  step: TimeStep;
  validatedOnly: boolean;
}

export interface ChoroplethItem {
  unitCode: string;
  /** null = no data. */
  value: number | null;
  thresholdBreached: boolean;
  alertCount?: number;
  alertSeverity?: "warning" | "critical";
  /** Dominant workflow state of the underlying records. */
  state?: DataState;
  /** Share of non-validated records, 0 to 1. */
  provisionalShare?: number;
}

export interface ChoroplethResponse {
  indicatorId: string;
  unit: string;
  level: AdminLevel;
  day: string;
  items: ChoroplethItem[];
  classification?: Classification;
  asOf: string;
  stateBreakdown: StateBreakdown;
}

export interface SymbolItem {
  siteId: string;
  name: string;
  unitCode: string;
  lon: number;
  lat: number;
  value: number;
  provisionalShare?: number;
  alertCount?: number;
  alertSeverity?: "warning" | "critical";
}

export interface SymbolsResponse {
  indicatorId: string;
  unit: string;
  day: string;
  items: SymbolItem[];
  asOf: string;
}

export interface DetailResponse {
  kind: "unit" | "site";
  code: string;
  name: string;
  level?: AdminLevel;
  indicator: { id: string; label: string; unit: string; kind: "count" | "rate" };
  value: number | null;
  /** Value per period over the recent past, ending at the displayed period. */
  trend: { date: string; value: number }[];
  /** Latest entries of the aggregated journal (never individual records, R-NF-13). */
  latest: { at: string; label: string; value: number | null }[];
  recordCount: number;
  stateBreakdown: StateBreakdown;
  lastUpdate: string;
  alerts?: { count: number; critical: number };
  /** Minimal cohort size below which counts are replaced by "< n" (default 5). */
  minCount?: number;
  /** Set for a site: link target in the monitoring points screen. */
  siteHref?: string;
}

export interface MapDataSource {
  getLayers(signal?: AbortSignal): Promise<MapLayerDef[]>;
  getTimeline(indicatorId: string, signal?: AbortSignal): Promise<TimelineResponse>;
  getChoropleth(params: DataParams & { level: AdminLevel }, signal?: AbortSignal): Promise<ChoroplethResponse>;
  getSymbols(params: DataParams, signal?: AbortSignal): Promise<SymbolsResponse>;
  getUnitDetail(code: string, params: DataParams & { level: AdminLevel }, signal?: AbortSignal): Promise<DetailResponse>;
  getSiteDetail(id: string, params: DataParams, signal?: AbortSignal): Promise<DetailResponse>;
}

/** What the map needs to know about one boundary feature (name, parent, centroid, bounding box). */
export interface UnitInfo {
  code: string;
  name: string;
  parentCode?: string;
  /** [lon, lat] */
  centroid: [number, number];
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  /** Priority unit of the project (drawn with a dotted outline). */
  priority?: boolean;
  /** Optional [lon, lat] where the name and the flow arcs are anchored (defaults to the centroid). */
  anchor?: [number, number];
}

export interface GeoMeta {
  /** True while the boundaries are not the authoritative dataset (open question Q15). */
  provisional: boolean;
  source: string;
  vintage: string;
  levels: AdminLevel[];
  /** Optional self-hosted PMTiles basemap (R-MP-9). */
  basemapUrl?: string;
  /** Optional GeoJSON of the land silhouette (coast line), drawn under the units. */
  landUrl?: string;
}

export type GeoSourceSpec =
  | { kind: "geojson"; data: GeoJSON.FeatureCollection }
  | { kind: "vector"; url: string; sourceLayer: string };

/** Interchangeable boundary provider: static GeoJSON for the demonstration, PMTiles in production. */
export interface GeoProvider {
  getMeta(): Promise<GeoMeta>;
  getSource(level: AdminLevel): Promise<GeoSourceSpec>;
  getUnits(level: AdminLevel): Promise<UnitInfo[]>;
  /** Land silhouette; null when the provider has none. */
  getLand?(): Promise<GeoJSON.FeatureCollection | null>;
}

export type Selection = { kind: "unit"; code: string } | { kind: "site"; id: string } | null;
