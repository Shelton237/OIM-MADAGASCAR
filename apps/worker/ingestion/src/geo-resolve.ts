import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import type { AdminLevel } from "@mdp/shared";
import { normaliseKey } from "./text";
import { locationKey, type PlaceInput } from "./normalise";

/**
 * Resolution of a place to the administrative reference (R-GEO-1, R-GEO-3). Rules:
 *  - only exact matches count (normalised name, accepted variant, or a code); similarity is for suggestions only;
 *  - several candidates is "ambiguous", never a pick;
 *  - what cannot be resolved is returned as quarantined, with a reason, so the caller can keep it for manual mapping.
 */

export const LEVEL_DEPTH: Record<AdminLevel, number> = { region: 1, district: 2, commune: 3 };
const LEVELS: AdminLevel[] = ["region", "district", "commune"];

export interface UnitRec {
  id: string;
  level: AdminLevel;
  parentId: string | null;
  name: string;
  nameKey: string;
  bbox: number[] | null;
}
export interface SiteRec {
  id: string;
  code: string;
  nameKey: string;
  unitId: string | null;
}

export class GeoIndex {
  readonly units = new Map<string, UnitRec>();
  private readonly byName = new Map<string, Set<string>>();
  private readonly byCode = new Map<string, Set<string>>();
  private readonly byAlias = new Map<string, Set<string>>();
  readonly sitesByCode = new Map<string, SiteRec>();
  private readonly sitesByKey = new Map<string, Set<SiteRec>>();
  private readonly siteAliases = new Map<string, Set<SiteRec>>();
  geometries: Map<string, unknown> | null = null;
  readonly loadedAt = Date.now();

  private static add<T>(m: Map<string, Set<T>>, k: string, v: T): void {
    const s = m.get(k) ?? new Set<T>();
    s.add(v);
    m.set(k, s);
  }

  addUnit(u: UnitRec, codes: (string | null)[]): void {
    this.units.set(u.id, u);
    GeoIndex.add(this.byName, `${u.level}|${u.nameKey}`, u.id);
    for (const c of codes) if (c) GeoIndex.add(this.byCode, c.trim().toLowerCase(), u.id);
  }
  addAlias(unitId: string, aliasKey: string): void {
    GeoIndex.add(this.byAlias, aliasKey, unitId);
  }
  addSite(s: SiteRec): void {
    this.sitesByCode.set(s.code.toLowerCase(), s);
    GeoIndex.add(this.sitesByKey, s.nameKey, s);
  }
  addSiteAlias(site: SiteRec, aliasKey: string): void {
    GeoIndex.add(this.siteAliases, aliasKey, site);
  }

  /** Units matching a label (name, variant or code), restricted to a level when given. */
  match(label: string, level?: AdminLevel): UnitRec[] {
    const key = normaliseKey(label);
    const ids = new Set<string>();
    if (key) {
      for (const l of level ? [level] : LEVELS) for (const id of this.byName.get(`${l}|${key}`) ?? []) ids.add(id);
      for (const id of this.byAlias.get(key) ?? []) ids.add(id);
    }
    for (const id of this.byCode.get(label.trim().toLowerCase()) ?? []) ids.add(id);
    return [...ids].map((id) => this.units.get(id)!).filter((u) => u && (!level || u.level === level));
  }

  findSite(label: string): SiteRec[] {
    const byCode = this.sitesByCode.get(label.trim().toLowerCase());
    if (byCode) return [byCode];
    const key = normaliseKey(label);
    return [...new Set([...(this.sitesByKey.get(key) ?? []), ...(this.siteAliases.get(key) ?? [])])];
  }
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, GeoIndex>();

/** Drops the cached index (call after any change to the reference in this process). */
export function invalidateGeoIndex(countryId?: string): void {
  if (countryId) cache.delete(countryId);
  else cache.clear();
}

export async function loadGeoIndex(db: Executor, countryId: string, opts: { fresh?: boolean } = {}): Promise<GeoIndex> {
  const hit = cache.get(countryId);
  if (hit && !opts.fresh && Date.now() - hit.loadedAt < CACHE_TTL_MS) return hit;
  const idx = new GeoIndex();
  const units = await db.execute<{
    id: string; level: AdminLevel; parent_id: string | null; name: string; name_key: string;
    national_code: string | null; iom_code: string | null; dhis2_org_unit_id: string | null; bbox: number[] | null;
  }>(sql`SELECT id, level, parent_id, name, name_key, national_code, iom_code, dhis2_org_unit_id, bbox
         FROM admin_units WHERE country_id = ${countryId} AND status = 'active'`);
  for (const u of units.rows) {
    idx.addUnit({ id: u.id, level: u.level, parentId: u.parent_id, name: u.name, nameKey: u.name_key, bbox: u.bbox }, [
      u.national_code,
      u.iom_code,
      u.dhis2_org_unit_id,
    ]);
  }
  const aliases = await db.execute<{ unit_id: string | null; site_id: string | null; alias_key: string }>(
    sql`SELECT unit_id, site_id, alias_key FROM location_aliases WHERE country_id = ${countryId}`,
  );
  const sites = await db.execute<{ id: string; code: string; name_key: string; unit_id: string | null }>(
    sql`SELECT id, code, name_key, unit_id FROM sites WHERE country_id = ${countryId} AND active`,
  );
  const siteById = new Map<string, SiteRec>();
  for (const s of sites.rows) {
    const rec = { id: s.id, code: s.code, nameKey: s.name_key, unitId: s.unit_id };
    siteById.set(s.id, rec);
    idx.addSite(rec);
  }
  for (const a of aliases.rows) {
    if (a.unit_id && idx.units.has(a.unit_id)) idx.addAlias(a.unit_id, a.alias_key);
    else if (a.site_id && siteById.has(a.site_id)) idx.addSiteAlias(siteById.get(a.site_id)!, a.alias_key);
  }
  cache.set(countryId, idx);
  return idx;
}

// ---- Point in polygon -----------------------------------------------------------------------------------------

type Ring = number[][];

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lon: number, lat: number, rings: Ring[]): boolean {
  const [outer, ...holes] = rings;
  if (!outer || !inRing(lon, lat, outer)) return false;
  return !holes.some((h) => inRing(lon, lat, h));
}

/** Pure point-in-polygon on GeoJSON Polygon / MultiPolygon (WGS84, lon/lat). Fallback when PostGIS is absent. */
export function pointInGeometry(lon: number, lat: number, geometry: unknown): boolean {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  if (!g?.coordinates) return false;
  if (g.type === "Polygon") return inPolygon(lon, lat, g.coordinates as Ring[]);
  if (g.type === "MultiPolygon") return (g.coordinates as Ring[][]).some((p) => inPolygon(lon, lat, p));
  return false;
}

export function bboxOf(geometry: unknown): number[] | null {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  if (!g?.coordinates) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === "number") {
      const [x, y] = c as number[];
      if (x! < minX) minX = x!;
      if (x! > maxX) maxX = x!;
      if (y! < minY) minY = y!;
      if (y! > maxY) maxY = y!;
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

let postgisCache: boolean | undefined;
/** True when the PostGIS columns of migration 0020 exist. */
export async function hasPostgis(db: Executor): Promise<boolean> {
  if (postgisCache === undefined) {
    const r = await db.execute<{ ok: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'admin_units' AND column_name = 'geom') AS ok`,
    );
    postgisCache = Boolean(r.rows[0]?.ok);
  }
  return postgisCache;
}
export function resetPostgisCache(): void {
  postgisCache = undefined;
}

/** Deepest active unit whose boundary contains the point, or null (outside every polygon or no boundaries loaded). */
export async function locatePoint(
  db: Executor,
  index: GeoIndex,
  countryId: string,
  lon: number,
  lat: number,
  opts: { forceJs?: boolean } = {},
): Promise<{ id: string; level: AdminLevel } | null> {
  if (!opts.forceJs && (await hasPostgis(db))) {
    const r = await db.execute<{ id: string; level: AdminLevel }>(sql`
      SELECT id, level FROM admin_units
      WHERE country_id = ${countryId} AND status = 'active' AND geom IS NOT NULL
        AND ST_Covers(geom, ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326))
      ORDER BY CASE level WHEN 'commune' THEN 3 WHEN 'district' THEN 2 ELSE 1 END DESC LIMIT 1`);
    return r.rows[0] ?? null;
  }
  if (!index.geometries) {
    const r = await db.execute<{ id: string; geometry: unknown }>(
      sql`SELECT id, geometry FROM admin_units WHERE country_id = ${countryId} AND status = 'active' AND geometry IS NOT NULL`,
    );
    index.geometries = new Map(r.rows.map((x) => [x.id, x.geometry]));
  }
  let best: UnitRec | null = null;
  for (const [id, geometry] of index.geometries) {
    const u = index.units.get(id);
    if (!u) continue;
    if (best && LEVEL_DEPTH[u.level] <= LEVEL_DEPTH[best.level]) continue;
    if (u.bbox && (lon < u.bbox[0]! || lon > u.bbox[2]! || lat < u.bbox[1]! || lat > u.bbox[3]!)) continue;
    if (pointInGeometry(lon, lat, geometry)) best = u;
  }
  return best ? { id: best.id, level: best.level } : null;
}

// ---- Resolution -----------------------------------------------------------------------------------------------

export type QuarantineReason = "no_match" | "ambiguous" | "outside_boundaries" | "unknown_site";

export type PlaceResolution =
  | { status: "resolved"; unitId: string; level: AdminLevel; siteId: string | null; via: "label" | "mapping" | "point" | "site"; flags: string[] }
  | { status: "quarantined"; reason: QuarantineReason; siteId: string | null; flags: string[] }
  | { status: "missing"; siteId: string | null; flags: string[] };

type LabelOutcome = { kind: "unit"; unit: UnitRec } | { kind: "ambiguous" } | { kind: "none" } | { kind: "empty" };

function resolveLabels(index: GeoIndex, parts: PlaceInput["parts"]): LabelOutcome {
  if (!parts.region && !parts.district && !parts.commune && !parts.label) return { kind: "empty" };
  let current: UnitRec | null = null;
  for (const level of LEVELS) {
    const label = parts[level];
    if (!label) continue;
    let candidates = index.match(label, level);
    if (current) {
      const children = candidates.filter((u) => u.parentId === current!.id);
      // A label that exists only under another parent is a different place: do not re-parent it.
      candidates = children;
      if (!children.length && level !== "region") {
        // maybe an intermediate level was skipped (commune given under a resolved region): accept descendants
        candidates = candidates.length ? candidates : index.match(label, level).filter((u) => isDescendant(index, u, current!.id));
      }
    }
    if (candidates.length === 0) return { kind: "none" };
    if (candidates.length > 1) return { kind: "ambiguous" };
    current = candidates[0]!;
  }
  if (parts.label && !current) {
    const c = index.match(parts.label);
    if (c.length === 0) return { kind: "none" };
    if (c.length > 1) return { kind: "ambiguous" };
    current = c[0]!;
  }
  return current ? { kind: "unit", unit: current } : { kind: "none" };
}

function isDescendant(index: GeoIndex, u: UnitRec, ancestorId: string): boolean {
  let p = u.parentId ? index.units.get(u.parentId) : undefined;
  while (p) {
    if (p.id === ancestorId) return true;
    p = p.parentId ? index.units.get(p.parentId) : undefined;
  }
  return false;
}

export async function resolvePlace(db: Executor, index: GeoIndex, countryId: string, input: PlaceInput): Promise<PlaceResolution> {
  const flags: string[] = [];
  let siteId: string | null = null;
  let siteUnit: string | null = null;
  if (input.site) {
    const found = index.findSite(input.site);
    if (found.length === 1) {
      siteId = found[0]!.id;
      siteUnit = found[0]!.unitId;
    } else flags.push(found.length ? "site_ambiguous" : "site_unmatched");
  }

  const outcome = resolveLabels(index, input.parts);
  const unitResult = (unit: { id: string; level: AdminLevel }, via: "label" | "mapping" | "point" | "site"): PlaceResolution => {
    if (siteUnit && via !== "site" && siteUnit !== unit.id && !isSameBranch(index, siteUnit, unit.id)) flags.push("site_unit_mismatch");
    return { status: "resolved", unitId: unit.id, level: unit.level, siteId, via, flags };
  };
  if (outcome.kind === "unit") return unitResult(outcome.unit, "label");

  const key = locationKey(input);
  // A site code that matches no single site, given without any other place information.
  const unknownSiteOnly = outcome.kind === "empty" && !input.point && !!input.site && !siteId;
  if ((outcome.kind !== "empty" || unknownSiteOnly) && key) {
    // A previous manual mapping of this exact label (R-GEO-3) is reused for every later occurrence.
    const m = await db.execute<{ resolved_unit_id: string }>(
      sql`SELECT resolved_unit_id FROM location_quarantine
          WHERE country_id = ${countryId} AND location_key = ${key} AND status = 'resolved' AND resolved_unit_id IS NOT NULL`,
    );
    const mapped = m.rows[0] && index.units.get(m.rows[0].resolved_unit_id);
    if (mapped) return unitResult(mapped, "mapping");
  }

  // GPS coordinates are exact: a point inside a polygon identifies the unit deterministically.
  if (input.point) {
    const hit = await locatePoint(db, index, countryId, input.point.longitude, input.point.latitude);
    if (hit) {
      if (outcome.kind !== "empty") flags.push("location_from_point");
      return unitResult(hit, "point");
    }
  }
  if (siteUnit && index.units.has(siteUnit) && outcome.kind === "empty") return unitResult(index.units.get(siteUnit)!, "site");

  // An unknown site code alone is held for an administrator to map (R-GEO-3), like an unknown label.
  if (unknownSiteOnly) return { status: "quarantined", reason: "unknown_site", siteId, flags };
  if (outcome.kind === "empty" && !input.point) return { status: "missing", siteId, flags };
  const reason: QuarantineReason =
    outcome.kind === "ambiguous" ? "ambiguous" : outcome.kind === "empty" ? "outside_boundaries" : "no_match";
  return { status: "quarantined", reason, siteId, flags };
}

function isSameBranch(index: GeoIndex, a: string, b: string): boolean {
  const ua = index.units.get(a);
  const ub = index.units.get(b);
  return !!ua && !!ub && (isDescendant(index, ua, b) || isDescendant(index, ub, a));
}
