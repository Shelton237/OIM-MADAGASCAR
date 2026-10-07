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

function siteFrom(x: { id: string; code: string | null; name: string; lon: number | null; lat: number | null; admin_unit_id: string | null; status: string }): SiteInfo {
  return { id: x.id, code: x.code, name: x.name, lon: x.lon, lat: x.lat, adminUnitId: x.admin_unit_id, status: x.status };
}

/** Sites usable by a project: those attached to it, plus country-wide sites (project_id NULL). */
export async function listSites(db: Executor, src: SourceRelations, countryId: string, projectId: string): Promise<SiteInfo[]> {
  const r = await rows<{ id: string; code: string | null; name: string; lon: number | null; lat: number | null; admin_unit_id: string | null; status: string }>(
    db,
    sql`SELECT id, code, name, lon, lat, admin_unit_id, status FROM ${rel(src.sites)}
        WHERE country_id = ${countryId}::uuid AND (project_id IS NULL OR project_id = ${projectId}::uuid) ORDER BY name`,
  );
  return r.map(siteFrom);
}

export async function sitesById(db: Executor, src: SourceRelations, ids: readonly string[]): Promise<Map<string, SiteInfo>> {
  const out = new Map<string, SiteInfo>();
  if (!ids.length) return out;
  const r = await rows<{ id: string; code: string | null; name: string; lon: number | null; lat: number | null; admin_unit_id: string | null; status: string }>(
    db,
    sql`SELECT id, code, name, lon, lat, admin_unit_id, status FROM ${rel(src.sites)} WHERE id = ANY(${uuidArray(ids)})`,
  );
  for (const x of r) out.set(x.id, siteFrom(x));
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
