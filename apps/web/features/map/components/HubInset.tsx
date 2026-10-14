"use client";

import type * as GeoJSON from "geojson";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { SymbolItem } from "../api/types";
import { ringPath, shapeOf, symbolPath, type Pt } from "../lib/flowmap";
import { mapVar } from "../lib/palette";

export interface HubInsetProps {
  hubName: string;
  /** Short label of the displayed period (for example "02/06"). */
  periodLabel: string;
  sites: readonly SymbolItem[];
  /** Boundaries and land silhouette drawn under the points (the same files as the main map). */
  boundaries?: GeoJSON.FeatureCollection | null;
  land?: GeoJSON.FeatureCollection | null;
  selectedId?: string | null;
  /** Zooms the main map on the hub: [west, south, east, north]. */
  onZoom: (bbox: [number, number, number, number]) => void;
  onSelectSite: (siteId: string) => void;
}

const NEAR_DEGREES = 0.35;
const VW = 160;
const VH = 100;

/** Largest group of sites lying close to each other (the "hub"); null when no two sites are close. */
export function hubGroup(sites: readonly SymbolItem[]): SymbolItem[] | null {
  const valid = sites.filter((s) => Number.isFinite(s.lon) && Number.isFinite(s.lat));
  let best: SymbolItem[] = [];
  for (const center of valid) {
    const group = valid.filter((s) => Math.abs(s.lon - center.lon) <= NEAR_DEGREES && Math.abs(s.lat - center.lat) <= NEAR_DEGREES);
    if (group.length > best.length) best = group;
  }
  return best.length >= 2 ? best : null;
}

/** Bounding box [west, south, east, north] of a group of sites. */
export function groupBbox(group: readonly Pick<SymbolItem, "lon" | "lat">[]): [number, number, number, number] {
  const lons = group.map((s) => s.lon);
  const lats = group.map((s) => s.lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Local projection of the inset: the group bounding box with a margin, true proportions at its latitude, centred. */
export function insetProjection(bbox: [number, number, number, number]): (p: readonly [number, number]) => Pt {
  const [w, s, e, n] = bbox;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const spanX = Math.max(0.03, (e - w) * k) * 1.7;
  const spanY = Math.max(0.03, n - s) * 1.7;
  const scale = Math.min(VW / spanX, VH / spanY);
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  return ([lon, lat]) => ({ x: VW / 2 + (lon - cx) * k * scale, y: VH / 2 - (lat - cy) * scale });
}

function rings(fc: GeoJSON.FeatureCollection | null | undefined): number[][][] {
  return (fc?.features ?? []).flatMap((f) => {
    const g = f.geometry;
    if (!g) return [];
    if (g.type === "Polygon") return [g.coordinates[0] as number[][]];
    if (g.type === "MultiPolygon") return g.coordinates.map((p) => p[0] as number[][]);
    return [];
  });
}

/**
 * Zoom on the monitoring points of the hub (bottom right of the map), drawn from their coordinates and the boundary files: no
 * hand-placed geometry. The title zooms the main map on the hub; each point opens its detail. Values stay in the panel and table.
 */
export function HubInset({ hubName, periodLabel, sites, boundaries, land, selectedId, onZoom, onSelectSite }: HubInsetProps) {
  const t = useTranslations("map.inset");
  const group = hubGroup(sites);
  const bbox = group ? groupBbox(group) : null;
  const to = useMemo(() => (bbox ? insetProjection(bbox) : null), [bbox?.join(",")]);
  const landD = useMemo(() => (to ? rings(land).map((r) => ringPath(r, to)).join("") : ""), [land, to]);
  const cellsD = useMemo(() => (to ? rings(boundaries).map((r) => ringPath(r, to)).join("") : ""), [boundaries, to]);
  if (!group || !bbox || !to) return null;
  const max = Math.max(1, ...group.map((s) => s.value));
  return (
    <aside className="map-inset" aria-label={t("aria", { hub: hubName })}>
      <div className="map-inset-title">
        <button type="button" className="map-inset-zoom" onClick={() => onZoom(bbox)} aria-label={t("zoom", { hub: hubName })}>
          <strong>{hubName}</strong>
          <span aria-hidden="true"> ⤢</span>
        </button>
        <span className="num">{periodLabel}</span>
      </div>
      <svg viewBox={`0 0 ${VW} ${VH}`} focusable="false">
        <rect width={VW} height={VH} style={{ fill: mapVar("sea") }} aria-hidden="true" />
        {landD ? <path d={landD} aria-hidden="true" style={{ fill: mapVar("land"), stroke: mapVar("coast"), strokeWidth: 1 }} /> : null}
        {cellsD ? <path d={cellsD} aria-hidden="true" style={{ fill: landD ? "none" : mapVar("land"), stroke: mapVar("coast"), strokeWidth: 0.6, strokeOpacity: 0.6 }} /> : null}
        {group.map((s) => {
          const p = to([s.lon, s.lat]);
          const r = 2.5 + Math.sqrt(s.value / max) * 7;
          const shape = shapeOf(s.symbol);
          const alert = (s.alertCount ?? 0) > 0;
          const selected = selectedId === s.siteId;
          const right = p.x < VW * 0.7;
          return (
            <g
              key={s.siteId}
              role="button"
              tabIndex={0}
              aria-label={t("site", { name: s.name })}
              className="map-inset-site"
              onClick={() => onSelectSite(s.siteId)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectSite(s.siteId);
                }
              }}
            >
              {alert ? <path d={symbolPath(shape, p.x, p.y, r + 2.5)} style={{ fill: "none", stroke: mapVar("danger"), strokeWidth: 1.6 }} /> : null}
              <path d={symbolPath(shape, p.x, p.y, r)} style={{ fill: mapVar("poeFill"), stroke: selected ? "var(--brand-deep)" : mapVar("poeStroke"), strokeWidth: selected ? 2 : 1.2 }} />
              <text
                x={right ? p.x + r + 2 : p.x - r - 2}
                y={p.y + 2.5}
                textAnchor={right ? "start" : "end"}
                className="map-inset-label"
                style={{ paintOrder: "stroke", stroke: mapVar("labelHalo"), strokeWidth: 2.5, fill: mapVar("labelInk") }}
              >
                {s.name}
              </text>
            </g>
          );
        })}
      </svg>
    </aside>
  );
}
