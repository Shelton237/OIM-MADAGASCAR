import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";

/**
 * Administrative boundaries for the map, read from the reference data (R-GEO-4, R-MP-1): the polygons imported with
 * POST /api/ingestion/boundaries, with the source, vintage and licence of the current boundary set.
 *
 * Feature `code` is the code the analytics use for a unit (national code, else IOM code: view analytics_units) and
 * `parentCode` the one of its parent, so the choropleth, the symbols and the detail panel match the polygons.
 * Geometries are simplified for display by PostGIS (preserving topology, tolerance per level) and rounded to
 * 5 decimals (about 1 m): a district file stays small enough for a 4 Mbit/s link.
 */

export const MAP_LEVELS = ["region", "district", "commune"] as const;
export type MapLevel = (typeof MAP_LEVELS)[number];

export interface BoundaryMeta {
  /** False: authoritative or imported boundaries, as recorded with the boundary set. */
  provisional: false;
  name: string | null;
  source: string;
  vintage: string;
  licence: string | null;
  importedAt: string | null;
  /** Levels with at least one active unit that has a polygon, in hierarchical order. */
  levels: MapLevel[];
}

/** Simplification tolerance in degrees (about 1 km, 500 m, 200 m). */
const TOLERANCE: Record<MapLevel, number> = { region: 0.01, district: 0.005, commune: 0.002 };

let hasGeomColumn: Promise<boolean> | null = null;
async function geomColumnExists(db: Executor): Promise<boolean> {
  hasGeomColumn ??= db
    .execute<{ ok: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'admin_units' AND column_name = 'geom') AS ok`,
    )
    .then((r) => r.rows[0]?.ok === true)
    .catch((err) => {
      hasGeomColumn = null;
      throw err;
    });
  return hasGeomColumn;
}

/** Null when the country has no polygon at all: the map then falls back to its demonstration outlines. */
export async function boundaryMeta(db: Executor, countryId: string): Promise<BoundaryMeta | null> {
  const lv = await db.execute<{ level: MapLevel }>(sql`
    SELECT DISTINCT level FROM admin_units
    WHERE country_id = ${countryId}::uuid AND status = 'active' AND geometry IS NOT NULL
      AND COALESCE(national_code, iom_code) IS NOT NULL`);
  const present = new Set(lv.rows.map((r) => r.level));
  const levels = MAP_LEVELS.filter((l) => present.has(l));
  if (!levels.length) return null;
  const set = await db.execute<{ name: string; source: string; vintage: string; licence: string | null; imported_at: Date | string }>(sql`
    SELECT name, source, vintage, licence, imported_at FROM boundary_sets
    WHERE country_id = ${countryId}::uuid ORDER BY is_current DESC, imported_at DESC LIMIT 1`);
  const b = set.rows[0];
  return {
    provisional: false,
    name: b?.name ?? null,
    source: b?.source ?? "",
    vintage: b?.vintage ?? "",
    licence: b?.licence ?? null,
    importedAt: b ? new Date(b.imported_at).toISOString() : null,
    levels,
  };
}

export interface BoundaryFeature {
  type: "Feature";
  properties: { code: string; name: string; level: MapLevel; parentCode?: string };
  geometry: { type: "Polygon" | "MultiPolygon"; coordinates: unknown };
}
export interface BoundaryCollection {
  type: "FeatureCollection";
  features: BoundaryFeature[];
}

function roundCoords(c: unknown): unknown {
  if (typeof c === "number") return Math.round(c * 1e5) / 1e5;
  return Array.isArray(c) ? c.map(roundCoords) : c;
}

/** Active units of one level that have a polygon and a code, ordered by code. */
export async function boundaryFeatures(db: Executor, countryId: string, level: MapLevel): Promise<BoundaryCollection> {
  const tolerance = TOLERANCE[level];
  const geometry = (await geomColumnExists(db))
    ? sql`COALESCE(ST_AsGeoJSON(ST_Multi(ST_SimplifyPreserveTopology(u.geom, ${tolerance}::float8)), 5)::jsonb, u.geometry)`
    : sql`u.geometry`;
  const r = await db.execute<{ code: string; name: string; parent_code: string | null; geometry: BoundaryFeature["geometry"] | null }>(sql`
    SELECT COALESCE(u.national_code, u.iom_code) AS code, u.name, COALESCE(p.national_code, p.iom_code) AS parent_code,
           ${geometry} AS geometry
    FROM admin_units u LEFT JOIN admin_units p ON p.id = u.parent_id
    WHERE u.country_id = ${countryId}::uuid AND u.level = ${level}::text AND u.status = 'active'
      AND u.geometry IS NOT NULL AND COALESCE(u.national_code, u.iom_code) IS NOT NULL
    ORDER BY 1`);
  const features: BoundaryFeature[] = [];
  for (const row of r.rows) {
    const g = row.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon") || !Array.isArray(g.coordinates) || g.coordinates.length === 0) continue;
    features.push({
      type: "Feature",
      properties: { code: row.code, name: row.name, level, ...(row.parent_code ? { parentCode: row.parent_code } : {}) },
      geometry: { type: g.type, coordinates: roundCoords(g.coordinates) },
    });
  }
  return { type: "FeatureCollection", features };
}
