import type * as GeoJSON from "geojson";
import type { ExpressionSpecification, LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import type { GeoSourceSpec } from "../api/types";
import { FALLBACK_MAP_COLORS, type MapColors, type MapTheme } from "./palette";
import { MAX_RADIUS, MIN_RADIUS } from "./symbols";

/**
 * MapLibre style generated from the design tokens (00-design-system.md 2.4 and 8). No external resource is referenced:
 * no glyphs, no sprite, no tile server (R-MP-9). Boundaries come from a GeoJSON or a self-hosted PMTiles source.
 * Data-driven colours read feature state (slot, alert, provisional, selected, focus) so a new period never reloads geometry.
 */
export const SRC_ADMIN = "admin";
export const SRC_SITES = "sites";
export const SRC_BASEMAP = "basemap";
export const SRC_LAND = "land";

export const LAYER = {
  fill: "admin-fill",
  hatch: "admin-nodata",
  line: "admin-line",
  landFill: "land-fill",
  coast: "land-coast",
  priority: "admin-priority",
  provisional: "admin-provisional",
  alertHalo: "admin-alert-halo",
  alert: "admin-alert",
  selectedHalo: "admin-selected-halo",
  selected: "admin-selected",
  focus: "admin-focus",
  siteHalo: "site-halo",
  sites: "site-circles",
  clusters: "site-clusters",
  siteRing: "site-provisional-ring",
  siteAlertHalo: "site-alert-halo",
  siteAlert: "site-alert",
  siteSelected: "site-selected",
} as const;

/** Layers that answer clicks and hovers, topmost first. */
export const INTERACTIVE_SITE_LAYERS = [LAYER.sites, LAYER.clusters] as const;

export function imageNames(theme: MapTheme): { hatch: string; ring: string } {
  return { hatch: `hatch-${theme}`, ring: `ring-${theme}` };
}

export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Invalid colour: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const state = (name: string): ExpressionSpecification => ["coalesce", ["feature-state", name], 0];
const flag = (name: string): ExpressionSpecification => ["==", state(name), 1];

function fillColorExpression(c: MapColors): ExpressionSpecification {
  const match: unknown[] = ["match", state("slot")];
  c.ramp.forEach((color, i) => match.push(i + 1, color));
  match.push(c.land);
  return match as ExpressionSpecification;
}

/** Cluster circles keep the area-proportional rule on the summed value. */
export function clusterRadiusExpression(maxValue: number): ExpressionSpecification {
  const max = maxValue > 0 ? maxValue : 1;
  return ["min", MAX_RADIUS, ["+", MIN_RADIUS, ["*", MAX_RADIUS - MIN_RADIUS, ["sqrt", ["min", 1, ["/", ["get", "sum"], max]]]]]];
}

export interface StyleInput {
  theme: MapTheme;
  /** Computed `--map-*` tokens of the theme (readMapColors); the light fallback when absent. */
  colors?: MapColors;
  boundaries: GeoSourceSpec;
  /** Self-hosted PMTiles basemap (Protomaps layer names "earth" and "water"), optional. */
  basemapUrl?: string;
  sites?: GeoJSON.FeatureCollection;
  /** Land silhouette (GeoJSON): land colour under the units and coast line above them. */
  land?: GeoJSON.FeatureCollection | null;
  /** False when the level is a region: the dotted outline then marks priority units instead of provisional ones. */
  provisionalOutline?: boolean;
  /** Largest site value, for the cluster radius. */
  maxSiteValue?: number;
}

export const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export function buildMapStyle(input: StyleInput): StyleSpecification {
  const { theme, boundaries } = input;
  const c = input.colors ?? FALLBACK_MAP_COLORS;
  const names = imageNames(theme);

  const sources: Record<string, SourceSpecification> = {};
  if (input.basemapUrl) sources[SRC_BASEMAP] = { type: "vector", url: input.basemapUrl };
  if (boundaries.kind === "geojson") {
    sources[SRC_ADMIN] = { type: "geojson", data: boundaries.data, promoteId: "code" };
  } else {
    sources[SRC_ADMIN] = { type: "vector", url: boundaries.url, promoteId: { [boundaries.sourceLayer]: "code" } };
  }
  if (input.land) sources[SRC_LAND] = { type: "geojson", data: input.land };
  sources[SRC_SITES] = {
    type: "geojson",
    data: input.sites ?? EMPTY_FC,
    promoteId: "siteId",
    cluster: true,
    clusterRadius: 40,
    clusterMaxZoom: 6,
    clusterProperties: { sum: ["+", ["get", "value"]], alert: ["max", ["get", "alert"]] },
  };

  const adminLayer = <T extends LayerSpecification>(layer: T): T =>
    boundaries.kind === "vector" ? ({ ...layer, "source-layer": boundaries.sourceLayer } as T) : layer;

  const layers: LayerSpecification[] = [{ id: "background", type: "background", paint: { "background-color": c.sea } }];

  if (input.basemapUrl) {
    layers.push(
      { id: "basemap-earth", type: "fill", source: SRC_BASEMAP, "source-layer": "earth", paint: { "fill-color": c.land } },
      { id: "basemap-water", type: "fill", source: SRC_BASEMAP, "source-layer": "water", paint: { "fill-color": c.sea } },
    );
  }

  if (input.land) layers.push({ id: LAYER.landFill, type: "fill", source: SRC_LAND, paint: { "fill-color": c.land } });

  layers.push(
    adminLayer({
      id: LAYER.fill,
      type: "fill",
      source: SRC_ADMIN,
      paint: { "fill-color": fillColorExpression(c), "fill-color-transition": { duration: 300, delay: 0 } },
    }),
    // "No data" is a hatch, never a ramp colour (R-NF-20).
    adminLayer({
      id: LAYER.hatch,
      type: "fill",
      source: SRC_ADMIN,
      paint: { "fill-pattern": names.hatch, "fill-opacity": ["case", flag("nodata"), 1, 0] },
    }),
    adminLayer({
      id: LAYER.line,
      type: "line",
      source: SRC_ADMIN,
      paint: { "line-color": c.boundary, "line-width": 0.8 },
    }),
    // Priority units: dotted outline in ink (property `priority` of the boundary file).
    adminLayer({
      id: LAYER.priority,
      type: "line",
      source: SRC_ADMIN,
      filter: ["==", ["get", "priority"], true],
      paint: { "line-color": c.labelInk, "line-width": 1.2, "line-dasharray": [2, 1.5] },
    }),
    // Districts fully provisional: thin dotted outline in warn-ink.
    adminLayer({
      id: LAYER.provisional,
      type: "line",
      source: SRC_ADMIN,
      paint: { "line-color": c.warnInk, "line-width": 1.2, "line-dasharray": [1, 2], "line-opacity": input.provisionalOutline === false ? 0 : ["case", flag("provisional"), 1, 0] },
    }),
    ...(input.land ? [{ id: LAYER.coast, type: "line" as const, source: SRC_LAND, layout: { "line-join": "round" as const }, paint: { "line-color": c.coast, "line-width": 1.6 } }] : []),
    // Alert: red outline 3 px with an outer white halo of 1.5 px (contrast of red alone fails on c3 and c6), plus a badge (marker).
    adminLayer({
      id: LAYER.alertHalo,
      type: "line",
      source: SRC_ADMIN,
      layout: { "line-join": "round" },
      paint: { "line-color": c.alertHalo, "line-width": ["case", [">", state("alert"), 0], 6, 0] },
    }),
    adminLayer({
      id: LAYER.alert,
      type: "line",
      source: SRC_ADMIN,
      layout: { "line-join": "round" },
      paint: { "line-color": c.danger, "line-width": ["case", [">", state("alert"), 0], 3, 0] },
    }),
    adminLayer({
      id: LAYER.selectedHalo,
      type: "line",
      source: SRC_ADMIN,
      layout: { "line-join": "round" },
      paint: { "line-color": c.alertHalo, "line-width": ["case", flag("selected"), 5.5, 0] },
    }),
    adminLayer({
      id: LAYER.selected,
      type: "line",
      source: SRC_ADMIN,
      layout: { "line-join": "round" },
      paint: { "line-color": c.brandDeep, "line-width": ["case", flag("selected"), 2.5, 0] },
    }),
    adminLayer({
      id: LAYER.focus,
      type: "line",
      source: SRC_ADMIN,
      layout: { "line-join": "round" },
      paint: { "line-color": c.brand, "line-width": ["case", flag("focus"), 2, 0], "line-dasharray": [3, 2] },
    }),
    // Circles: proportional symbols superimposed on the choropleth (R-MP-3).
    {
      id: LAYER.siteHalo,
      type: "circle",
      source: SRC_SITES,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "onDark"], 1]],
      paint: { "circle-radius": ["+", ["get", "r"], 1.5], "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": c.onSolid, "circle-stroke-width": 1 },
    },
    {
      id: LAYER.sites,
      type: "circle",
      source: SRC_SITES,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": ["get", "r"],
        "circle-color": hexToRgba(c.brand, 0.25),
        "circle-stroke-color": c.brand,
        "circle-stroke-width": 1.5,
      },
    },
    {
      id: LAYER.clusters,
      type: "circle",
      source: SRC_SITES,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": clusterRadiusExpression(input.maxSiteValue ?? 1),
        "circle-color": hexToRgba(c.brand, 0.25),
        "circle-stroke-color": c.brand,
        "circle-stroke-width": 1.5,
      },
    },
    // Dotted ring for sites whose data is mostly provisional (circle strokes cannot be dashed).
    {
      id: LAYER.siteRing,
      type: "symbol",
      source: SRC_SITES,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "provHigh"], 1]],
      layout: {
        "icon-image": names.ring,
        "icon-size": ["/", ["*", ["+", ["get", "r"], 3], 2], 64],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
    {
      id: LAYER.siteAlertHalo,
      type: "circle",
      source: SRC_SITES,
      filter: ["all", ["!", ["has", "point_count"]], [">", ["get", "alert"], 0]],
      paint: { "circle-radius": ["+", ["get", "r"], 1.5], "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": c.alertHalo, "circle-stroke-width": 6 },
    },
    {
      id: LAYER.siteAlert,
      type: "circle",
      source: SRC_SITES,
      filter: ["all", ["!", ["has", "point_count"]], [">", ["get", "alert"], 0]],
      paint: { "circle-radius": ["+", ["get", "r"], 1.5], "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": c.danger, "circle-stroke-width": 3 },
    },
    {
      id: LAYER.siteSelected,
      type: "circle",
      source: SRC_SITES,
      filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": ["+", ["get", "r"], 3],
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": c.brandDeep,
        "circle-stroke-width": ["case", flag("selected"), 2.5, 0],
      },
    },
  );

  return { version: 8, sources, layers };
}
