import type * as GeoJSON from "geojson";
import type { UnitInfo } from "../api/types";

type Ring = number[][];

function ringArea(ring: Ring): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i] as number[];
    const [x2, y2] = ring[(i + 1) % ring.length] as number[];
    a += (x1 as number) * (y2 as number) - (x2 as number) * (y1 as number);
  }
  return a / 2;
}

/** Area-weighted centroid of a ring; falls back to the vertex mean for degenerate rings. */
export function ringCentroid(ring: Ring): [number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i] as [number, number];
    const [x2, y2] = ring[(i + 1) % ring.length] as [number, number];
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-12) {
    const n = ring.length || 1;
    return [ring.reduce((s, p) => s + (p[0] as number), 0) / n, ring.reduce((s, p) => s + (p[1] as number), 0) / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

function outerRings(geometry: GeoJSON.Geometry): Ring[] {
  if (geometry.type === "Polygon") return [geometry.coordinates[0] as Ring];
  if (geometry.type === "MultiPolygon") return geometry.coordinates.map((p) => p[0] as Ring);
  return [];
}

/** Centroid of the largest outer ring (the mainland for a multi-part unit). */
export function geometryCentroid(geometry: GeoJSON.Geometry): [number, number] | null {
  const rings = outerRings(geometry);
  if (rings.length === 0) return null;
  const largest = rings.reduce((best, r) => (Math.abs(ringArea(r)) > Math.abs(ringArea(best)) ? r : best));
  return ringCentroid(largest);
}

export function geometryBbox(geometry: GeoJSON.Geometry): [number, number, number, number] | null {
  const rings = outerRings(geometry);
  if (rings.length === 0) return null;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      w = Math.min(w, p[0] as number);
      e = Math.max(e, p[0] as number);
      s = Math.min(s, p[1] as number);
      n = Math.max(n, p[1] as number);
    }
  }
  return [w, s, e, n];
}

export function mergeBbox(boxes: readonly [number, number, number, number][]): [number, number, number, number] | null {
  if (boxes.length === 0) return null;
  return boxes.reduce((acc, b) => [Math.min(acc[0], b[0]), Math.min(acc[1], b[1]), Math.max(acc[2], b[2]), Math.max(acc[3], b[3])]);
}

/** Boundary features must carry a string `code` and a `name`; others are ignored. */
export function unitsFromFeatures(fc: GeoJSON.FeatureCollection): UnitInfo[] {
  const units: UnitInfo[] = [];
  for (const f of fc.features) {
    const code = f.properties?.code;
    if (typeof code !== "string" || !f.geometry) continue;
    const centroid = geometryCentroid(f.geometry);
    const bbox = geometryBbox(f.geometry);
    if (!centroid || !bbox) continue;
    const name = typeof f.properties?.name === "string" ? f.properties.name : code;
    const parentCode = typeof f.properties?.parentCode === "string" ? f.properties.parentCode : undefined;
    const priority = f.properties?.priority === true ? true : undefined;
    const a = f.properties?.anchor;
    const anchor = Array.isArray(a) && a.length === 2 && a.every((n) => typeof n === "number") ? ([a[0], a[1]] as [number, number]) : undefined;
    units.push({ code, name, parentCode, centroid, bbox, ...(priority ? { priority } : {}), ...(anchor ? { anchor } : {}) });
  }
  return units;
}
