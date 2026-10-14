import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import type { UnitLevel } from "@mdp/shared";
import { rel, rows, uuidArray, type SourceRelations } from "./source";

/** Geography lookups through the analytics_units / analytics_sites contract views. */

export interface UnitInfo {
  id: string;
  level: UnitLevel;
  code: string | null;
  name: string;
  parentId: string | null;
  parentName: string | null;
}
export interface SiteInfo {
  id: string;
  code: string | null;
  name: string;
  lon: number | null;
  lat: number | null;
  adminUnitId: string | null;
  status: string;
  /** Site type of the reference data (point_of_entry, flow_monitoring_point, health_facility, other); null when unknown. */
  type: string | null;
}

export async function listUnits(db: Executor, src: SourceRelations, countryId: string, level: string): Promise<UnitInfo[]> {
  const r = await rows<{ id: string; level: UnitLevel; code: string | null; name: string; parent_id: string | null; parent_name: string | null }>(
    db,
    sql`SELECT u.id, u.level, u.code, u.name, u.parent_id, p.name AS parent_name
        FROM ${rel(src.units)} u LEFT JOIN ${rel(src.units)} p ON p.id = u.parent_id
        WHERE u.country_id = ${countryId}::uuid AND u.level = ${level}::text ORDER BY u.name`,
  );
  return r.map((x) => ({ id: x.id, level: x.level, code: x.code, name: x.name, parentId: x.parent_id, parentName: x.parent_name }));
}

export async function unitsById(db: Executor, src: SourceRelations, ids: readonly string[]): Promise<Map<string, UnitInfo>> {
  const out = new Map<string, UnitInfo>();
  if (!ids.length) return out;
  const r = await rows<{ id: string; level: UnitLevel; code: string | null; name: string; parent_id: string | null; parent_name: string | null }>(
    db,
    sql`SELECT u.id, u.level, u.code, u.name, u.parent_id, p.name AS parent_name
        FROM ${rel(src.units)} u LEFT JOIN ${rel(src.units)} p ON p.id = u.parent_id WHERE u.id = ANY(${uuidArray(ids)})`,
  );
  for (const x of r) out.set(x.id, { id: x.id, level: x.level, code: x.code, name: x.name, parentId: x.parent_id, parentName: x.parent_name });
  return out;
}

type SiteRow = { id: string; code: string | null; name: string; lon: number | null; lat: number | null; admin_unit_id: string | null; status: string; site_type: string | null };

function siteFrom(x: SiteRow): SiteInfo {
  return { id: x.id, code: x.code, name: x.name, lon: x.lon, lat: x.lat, adminUnitId: x.admin_unit_id, status: x.status, type: x.site_type ?? null };
}

/** Sites usable by a project: those attached to it, plus country-wide sites (project_id NULL). */
export async function listSites(db: Executor, src: SourceRelations, countryId: string, projectId: string): Promise<SiteInfo[]> {
  const r = await rows<SiteRow>(
    db,
    sql`SELECT id, code, name, lon, lat, admin_unit_id, status, site_type FROM ${rel(src.sites)}
        WHERE country_id = ${countryId}::uuid AND (project_id IS NULL OR project_id = ${projectId}::uuid) ORDER BY name`,
  );
  return r.map(siteFrom);
}

export async function sitesById(db: Executor, src: SourceRelations, ids: readonly string[]): Promise<Map<string, SiteInfo>> {
  const out = new Map<string, SiteInfo>();
  if (!ids.length) return out;
  const r = await rows<SiteRow>(
    db,
    sql`SELECT id, code, name, lon, lat, admin_unit_id, status, site_type FROM ${rel(src.sites)} WHERE id = ANY(${uuidArray(ids)})`,
  );
  for (const x of r) out.set(x.id, siteFrom(x));
  return out;
}

/**
 * Unit of each id at a coarser or equal `level` (its ancestor, or itself). A unit that is already coarser than the level
 * (a region asked at district level) is returned as it is, so its values are never lost.
 */
export async function unitsAtLevel(db: Executor, src: SourceRelations, ids: readonly string[], level: UnitLevel): Promise<Map<string, UnitInfo>> {
  const out = new Map<string, UnitInfo>();
  if (!ids.length) return out;
  const r = await rows<{ start: string; id: string; level: UnitLevel; code: string | null; name: string; parent_id: string | null }>(
    db,
    sql`WITH RECURSIVE t AS (
          SELECT u.id AS start, u.id, u.level, u.code, u.name, u.parent_id FROM ${rel(src.units)} u WHERE u.id = ANY(${uuidArray(ids)})
          UNION ALL
          SELECT t.start, p.id, p.level, p.code, p.name, p.parent_id FROM t JOIN ${rel(src.units)} p ON p.id = t.parent_id WHERE t.level <> ${level}::text
        ) SELECT start, id, level, code, name, parent_id FROM t WHERE level = ${level}::text`,
  );
  for (const x of r) out.set(x.start, { id: x.id, level: x.level, code: x.code, name: x.name, parentId: x.parent_id, parentName: null });
  const missing = ids.filter((id) => !out.has(id));
  if (missing.length) for (const [id, u] of await unitsById(db, src, missing)) out.set(id, u);
  return out;
}

/** The unit and all its descendants (region > district > commune). */
export async function unitWithDescendants(db: Executor, src: SourceRelations, unitId: string): Promise<string[]> {
  const r = await rows<{ id: string }>(
    db,
    sql`WITH RECURSIVE t AS (
          SELECT id FROM ${rel(src.units)} WHERE id = ${unitId}::uuid
          UNION ALL
          SELECT u.id FROM ${rel(src.units)} u JOIN t ON u.parent_id = t.id
        ) SELECT id FROM t`,
  );
  return r.map((x) => x.id);
}

/** Ids of the sites located in a unit or below. */
export async function siteIdsInUnit(db: Executor, src: SourceRelations, countryId: string, projectId: string, unitId: string): Promise<string[]> {
  const units = await unitWithDescendants(db, src, unitId);
  if (!units.length) return [];
  const r = await rows<{ id: string }>(
    db,
    sql`SELECT id FROM ${rel(src.sites)}
        WHERE country_id = ${countryId}::uuid AND (project_id IS NULL OR project_id = ${projectId}::uuid) AND admin_unit_id = ANY(${uuidArray(units)})`,
  );
  return r.map((x) => x.id);
}
