/**
 * Data contracts used by the map (docs/api/analytics.md, section "Carte").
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
  /** Number of classes, 3 to 5 (default 5). Ignored for "manual", where it is breaks.length + 1. */
  classes: number;
  /** Inner class boundaries, ascending: "manual" boundaries, or the boundaries the server computed over every period. */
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
  /** Set when the indicator counts the flows towards the monitoring points (`in`, entries) or away from them (`out`, exits). */
  flow?: FlowDirection;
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
  /** Active alerts of the indicator by the last day of their window (markers of the slider). */
  alerts?: { date: string; count: number; critical: number }[];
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
  /** Value of the preceding period of the same step (day, week or month before); null when unknown. */
  previousValue?: number | null;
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

/** Shape of a site on the map; configured per site (`sitePages.sites[code].symbol`) or derived from the site type. */
export type SiteSymbol = "airport" | "port" | "bus" | "road" | "poe" | "fmp" | "health" | "circle";

export interface SymbolItem {
  siteId: string;
  siteCode?: string | null;
  name: string;
  symbol?: SiteSymbol;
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
  /** Site only: time of the last record and the silence delay of the project (active / silent status). */
  lastSubmissionAt?: string | null;
  silentAfterHours?: number;
}

export type FlowDirection = "in" | "out";

export interface FlowItem {
  /** Unit of origin of an entry (`in`); null for an exit. */
  originCode: string | null;
  /** Unit of destination of an exit (`out`); null for an entry. */
  destCode: string | null;
  /** Monitoring point at the other end of the flow. */
  siteId: string;
  name: string;
  value: number | null;
  previousValue: number | null;
  /** Below the minimal cell size (R-NF-13): the value is not given. */
  suppressed: boolean;
}

export interface FlowsResponse {
  direction: FlowDirection;
  level: AdminLevel;
  indicatorId: string | null;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  items: FlowItem[];
  /** Flows from or to other countries (units configured as abroad), with an optional [lon, lat] where their arc starts. */
  abroad: { key: string; label: string; anchor?: [number, number]; value: number | null; previousValue: number | null; suppressed: boolean }[];
  /** Flows whose place could not be placed in a unit (quarantined records). */
  unplaced: number;
  total: number | null;
  previousTotal: number | null;
  /** Largest pair over every period of the step: fixed scale of the arc widths. */
  scaleMax: number;
  minCount: number;
  asOf: string | null;
  provisionalShare: number;
  /**
   * Transport filter of the flows: `configured` = the project has a transport indicator, `available` = the flow records
   * carry the mode (same form), `modes` = its categories. Absent from a data source that does not know the filter.
   */
  transport?: { configured: boolean; available: boolean; modes: { key: string; label: string }[]; selected: string | null };
}

export interface FlowParams {
  day: string;
  step: TimeStep;
  validatedOnly: boolean;
  level: AdminLevel;
  direction: FlowDirection;
  /** One monitoring point; absent: all the points of the project. */
  siteId?: string;
  /** One transport mode (a key of `FlowsResponse.transport.modes`); absent: every mode. */
  transport?: string;
}

export interface MapDataSource {
  getLayers(signal?: AbortSignal): Promise<MapLayerDef[]>;
  getTimeline(indicatorId: string, signal?: AbortSignal): Promise<TimelineResponse>;
  getChoropleth(params: DataParams & { level: AdminLevel }, signal?: AbortSignal): Promise<ChoroplethResponse>;
  getSymbols(params: DataParams, signal?: AbortSignal): Promise<SymbolsResponse>;
  getUnitDetail(code: string, params: DataParams & { level: AdminLevel }, signal?: AbortSignal): Promise<DetailResponse>;
  getSiteDetail(id: string, params: DataParams, signal?: AbortSignal): Promise<DetailResponse>;
  /** Origin-destination flows; optional so that a source without flows still draws the choropleth and the symbols. */
  getFlows?(params: FlowParams, signal?: AbortSignal): Promise<FlowsResponse>;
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
  /**
   * Optional GeoJSON of the geographic context: neighbouring land (`kind: "land"`, polygons) and main cities
   * (`kind: "city"`, points with `name`), drawn in muted colours around the units (docs/runbooks/carte-contexte.md).
   */
  contextUrl?: string;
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
  /** Geographic context (neighbouring land, main cities); null when the provider has none. */
  getContext?(): Promise<GeoJSON.FeatureCollection | null>;
}

export type Selection = { kind: "unit"; code: string } | { kind: "site"; id: string } | null;
