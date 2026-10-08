"use client";

import { useTranslations } from "next-intl";
import type { SymbolItem } from "../api/types";
import { MOCK_COLORS } from "../lib/flowmap";
import type { MapTheme } from "../lib/palette";

export interface HubInsetProps {
  theme: MapTheme;
  hubName: string;
  /** Short label of the displayed period (for example "02/06"). */
  periodLabel: string;
  sites: readonly SymbolItem[];
  /** Value mapped to the largest circle (defaults to twice the largest value shown). */
  scaleMax?: number;
}

const NEAR_DEGREES = 0.35;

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

/** Placement of the four known points in the 150 x 96 inset of the mockup; other points are spread over the free area. */
const KNOWN: Record<string, [number, number]> = { aeroport: [118, 24], parcage: [62, 36], port: [22, 46], quai: [38, 55] };
const keyOf = (name: string) => {
  const n = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return Object.keys(KNOWN).find((k) => n.startsWith(k));
};

const X0 = 16;
const X1 = 132;
const Y0 = 22;
const Y1 = 58;

/** Schematic zoom on the monitoring points of the hub (bottom right of the map). Decorative: the values are in the table and the side panel. */
export function HubInset({ theme, hubName, periodLabel, sites, scaleMax }: HubInsetProps) {
  const t = useTranslations("map.inset");
  const group = hubGroup(sites);
  if (!group) return null;
  const c = MOCK_COLORS[theme];
  const lons = group.map((s) => s.lon);
  const lats = group.map((s) => s.lat);
  const minLon = Math.min(...lons);
  const maxLat = Math.max(...lats);
  const spanLon = Math.max(0.02, Math.max(...lons) - minLon);
  const spanLat = Math.max(0.02, maxLat - Math.min(...lats));
  const max = scaleMax && scaleMax > 0 ? scaleMax : Math.max(1, ...group.map((s) => s.value)) * 2;
  return (
    <aside className="map-inset" aria-label={t("aria", { hub: hubName })}>
      <div className="map-inset-title">
        <strong>{hubName}</strong>
        <span className="num">{periodLabel}</span>
      </div>
      <svg viewBox="0 0 150 96" aria-hidden="true">
        <rect width="150" height="96" fill={c.sea} />
        <path d="M0 60 L18 48 L40 44 L70 40 L95 30 L150 22 L150 0 L0 0 Z" fill={c.land} stroke={c.coast} strokeWidth="1" />
        <path d="M0 60 L20 70 L45 78 L80 86 L150 90 L150 96 L0 96 Z" fill={c.land} stroke={c.coast} strokeWidth="1" />
        {group.map((s) => {
          const known = keyOf(s.name);
          const x = known ? (KNOWN[known] as [number, number])[0] : X0 + ((s.lon - minLon) / spanLon) * (X1 - X0);
          const y = known ? (KNOWN[known] as [number, number])[1] : Y0 + ((maxLat - s.lat) / spanLat) * (Y1 - Y0);
          const r = 2 + Math.sqrt(s.value / max) * 9;
          return (
            <g key={s.siteId}>
              <circle cx={x} cy={y} r={r} fill={c.cobalt} fillOpacity="0.25" stroke={c.cobalt} strokeWidth="1.5" />
              <text x={x + r + 2} y={y + 3} className="map-inset-label" style={{ paintOrder: "stroke", stroke: c.surface, strokeWidth: 3, fill: c.ink2 }}>
                {s.name}
              </text>
            </g>
          );
        })}
      </svg>
    </aside>
  );
}
