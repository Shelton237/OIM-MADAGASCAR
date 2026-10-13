import type { AdminLevel, SiteType } from "@mdp/shared";
import { headerKey, type CsvTable } from "./csv";

/**
 * Pure logic of the reference imports (units, boundaries, sites): column mapping, row validation, comparison with
 * the reference and request chunking. The limits mirror the request schemas of `@mdp/shared` (ingestion.ts); the
 * server validates again and stays the authority.
 */

export const LEVELS: readonly AdminLevel[] = ["region", "district", "commune"];
export const SITE_KINDS: readonly SiteType[] = ["point_of_entry", "flow_monitoring_point", "health_facility", "other"];

export const LIMITS = {
  /** importUnitsSchema.rows.max */
  unitRowsPerRequest: 20_000,
  /** Rows per request of the confirmed import, so progress can be shown and no request runs for long. */
  unitRowsPerChunk: 2_000,
  /** importBoundariesSchema.features.max */
  featuresPerRequest: 5_000,
  /** Serialised features per boundary request (bytes); a single larger feature is sent alone. */
  boundaryBytesPerRequest: 8 * 1024 * 1024,
  /** Largest file read in the browser. */
  maxFileBytes: 200 * 1024 * 1024,
  text: 300,
  code: 100,
  aliases: 50,
} as const;

/** Validation problem of one source row; `key` is a message key under `adm.geoImport.issue`. */
export interface RowIssue {
  line: number;
  key: string;
  value?: string;
}

const cell = (cells: string[], index: number): string => (index >= 0 ? (cells[index] ?? "").trim() : "");

function guessColumn(headers: string[], candidates: string[]): number {
  const keys = headers.map(headerKey);
  for (const c of candidates) {
    const i = keys.indexOf(c);
    if (i >= 0) return i;
  }
  return -1;
}

// ---- Units ----------------------------------------------------------------------------------------------------

export const UNIT_FIELDS = ["code", "name", "level", "parentCode", "aliases", "iomCode", "dhis2OrgUnitId"] as const;
export type UnitField = (typeof UNIT_FIELDS)[number];
/** Column index per field; -1 when the file has no such column. */
export type UnitMapping = Record<UnitField, number>;

export function guessUnitMapping(headers: string[]): UnitMapping {
  return {
    code: guessColumn(headers, ["code", "pcode", "nationalcode", "codenational", "codenationale", "unitcode"]),
    name: guessColumn(headers, ["name", "nom", "libelle", "label", "unitname"]),
    level: guessColumn(headers, ["level", "niveau", "adminlevel"]),
    parentCode: guessColumn(headers, ["parentcode", "codeparent", "parent", "parentpcode"]),
    aliases: guessColumn(headers, ["aliases", "alias", "variantes", "variants", "altnames", "alternativenames", "autresnoms"]),
    iomCode: guessColumn(headers, ["iomcode", "codeoim", "codeiom", "dtmcode"]),
    dhis2OrgUnitId: guessColumn(headers, ["dhis2orgunitid", "dhis2", "dhis2id", "orgunit"]),
  };
}

const LEVEL_WORDS: Record<string, AdminLevel> = {
  region: "region", r: "region", "1": "region", adm1: "region", admin1: "region", faritra: "region",
  district: "district", d: "district", "2": "district", adm2: "district", admin2: "district", distrika: "district",
  commune: "commune", c: "commune", "3": "commune", adm3: "commune", admin3: "commune", kaominina: "commune",
};

/** Level written in a cell (`Région`, `region`, `ADM1`, `1`...), or null. */
export function parseLevel(value: string): AdminLevel | null {
  return LEVEL_WORDS[headerKey(value)] ?? null;
}

export interface UnitDraft {
  /** Source line (CSV) or 1-based position (JSON). */
  line: number;
  level: AdminLevel;
  name: string;
  nationalCode?: string;
  iomCode?: string;
  dhis2OrgUnitId?: string;
  parentCode?: string;
  aliases?: string[];
}

export interface UnitBuild {
  rows: UnitDraft[];
  issues: RowIssue[];
  /** Source rows that are not sent (at least one blocking issue). */
  rejected: number;
}

const splitAliases = (value: string): string[] =>
  value
    .split(/[|;]/)
    .map((a) => a.trim())
    .filter((a, i, all) => a !== "" && all.indexOf(a) === i);

function checkUnit(raw: { line: number; level: AdminLevel | null; levelText: string; name: string; code: string; parentCode: string; aliases: string[]; iomCode: string; dhis2: string }, issues: RowIssue[], seen: Map<string, number>): UnitDraft | null {
  const before = issues.length;
  const { line } = raw;
  if (!raw.name) issues.push({ line, key: "nameMissing" });
  else if (raw.name.length > LIMITS.text) issues.push({ line, key: "tooLong", value: raw.name.slice(0, 40) });
  if (!raw.level) issues.push(raw.levelText ? { line, key: "levelInvalid", value: raw.levelText } : { line, key: "levelMissing" });
  for (const code of [raw.code, raw.parentCode, raw.iomCode, raw.dhis2]) if (code.length > LIMITS.code) issues.push({ line, key: "tooLong", value: code.slice(0, 40) });
  if (raw.level && raw.level !== "region" && !raw.parentCode) issues.push({ line, key: "parentMissing" });
  if (raw.aliases.length > LIMITS.aliases || raw.aliases.some((a) => a.length > LIMITS.text)) issues.push({ line, key: "aliasesInvalid" });
  if (raw.level && raw.code) {
    const k = `${raw.level}|${raw.code}`;
    if (seen.has(k)) issues.push({ line, key: "duplicateCode", value: raw.code });
    else seen.set(k, line);
  }
  if (issues.length > before || !raw.level) return null;
  return {
    line,
    level: raw.level,
    name: raw.name,
    ...(raw.code ? { nationalCode: raw.code } : {}),
    ...(raw.iomCode ? { iomCode: raw.iomCode } : {}),
    ...(raw.dhis2 ? { dhis2OrgUnitId: raw.dhis2 } : {}),
    ...(raw.parentCode && raw.level !== "region" ? { parentCode: raw.parentCode } : {}),
    ...(raw.aliases.length ? { aliases: raw.aliases } : {}),
  };
}

/** Units from a CSV table and its column mapping. `fixedLevel` applies to every row when no level column is mapped. */
export function buildUnitsFromCsv(table: CsvTable, mapping: UnitMapping, fixedLevel: AdminLevel | null): UnitBuild {
  const issues: RowIssue[] = [];
  const rows: UnitDraft[] = [];
  const seen = new Map<string, number>();
  for (const r of table.rows) {
    const levelText = mapping.level >= 0 ? cell(r.cells, mapping.level) : "";
    const draft = checkUnit(
      {
        line: r.line,
        level: mapping.level >= 0 ? parseLevel(levelText) : fixedLevel,
        levelText,
        name: cell(r.cells, mapping.name),
        code: cell(r.cells, mapping.code),
        parentCode: cell(r.cells, mapping.parentCode),
        aliases: splitAliases(cell(r.cells, mapping.aliases)),
        iomCode: cell(r.cells, mapping.iomCode),
        dhis2: cell(r.cells, mapping.dhis2OrgUnitId),
      },
      issues,
      seen,
    );
    if (draft) rows.push(draft);
  }
  return { rows, issues, rejected: table.rows.length - rows.length };
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/**
 * Units from a JSON file in the API format: `{ rows: [...] }` or a bare array of
 * `{ level, name, nationalCode?, iomCode?, dhis2OrgUnitId?, parentCode?, aliases? }`. Throws `Error("jsonShape")`.
 */
export function buildUnitsFromJson(data: unknown): UnitBuild & { total: number } {
  const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { rows?: unknown }).rows) ? (data as { rows: unknown[] }).rows : null;
  if (!list) throw new Error("jsonShape");
  const issues: RowIssue[] = [];
  const rows: UnitDraft[] = [];
  const seen = new Map<string, number>();
  list.forEach((item, i) => {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const levelText = str(o.level);
    const aliases = Array.isArray(o.aliases) ? o.aliases.map(str).filter((a) => a !== "") : typeof o.aliases === "string" ? splitAliases(o.aliases) : [];
    const draft = checkUnit(
      {
        line: i + 1,
        level: levelText ? parseLevel(levelText) : null,
        levelText,
        name: str(o.name),
        code: str(o.nationalCode ?? o.code),
        parentCode: str(o.parentCode),
        aliases,
        iomCode: str(o.iomCode),
        dhis2: str(o.dhis2OrgUnitId),
      },
      issues,
      seen,
    );
    if (draft) rows.push(draft);
  });
  return { rows, issues, rejected: list.length - rows.length, total: list.length };
}

const DEPTH: Record<AdminLevel, number> = { region: 1, district: 2, commune: 3 };

/**
 * Splits the rows for the confirmed import: parents first (regions, then districts, then communes), so that every
 * parent is committed by an earlier request or earlier in the same one.
 */
export function chunkUnits(rows: UnitDraft[], size: number = LIMITS.unitRowsPerChunk): UnitDraft[][] {
  const sorted = [...rows].sort((a, b) => DEPTH[a.level] - DEPTH[b.level] || a.line - b.line);
  const out: UnitDraft[][] = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
}

/** Request body rows (the source line stays on the client to translate the server's row numbers back). */
export function toApiUnitRows(rows: UnitDraft[]) {
  return rows.map(({ line: _line, ...rest }) => rest);
}

// ---- Boundaries -----------------------------------------------------------------------------------------------

export interface BoundaryFeature {
  type: "Feature";
  properties: Record<string, unknown> | null;
  geometry: { type: "Polygon" | "MultiPolygon"; coordinates: unknown[] };
}

export interface BoundaryFile {
  features: BoundaryFeature[];
  /** Features left out: no geometry, or a geometry that is not a polygon (1-based positions). */
  skipped: { index: number; reason: "noGeometry" | "notPolygon" }[];
  total: number;
  /** Property names seen on the features, in first-seen order. */
  properties: string[];
  /** True when a sampled coordinate lies outside longitude/latitude ranges (a projected file, not EPSG:4326). */
  projected: boolean;
}

function firstPosition(coords: unknown): number[] | null {
  let c: unknown = coords;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number" ? (c as number[]) : null;
}

/** Reads a GeoJSON FeatureCollection. Throws `Error("notJson" | "notCollection" | "noFeatures")`. */
export function readBoundaryFile(text: string): BoundaryFile {
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error("notJson");
  }
  const fc = data as { type?: unknown; features?: unknown };
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) throw new Error("notCollection");
  if (fc.features.length === 0) throw new Error("noFeatures");
  const features: BoundaryFeature[] = [];
  const skipped: BoundaryFile["skipped"] = [];
  const props: string[] = [];
  const seenProps = new Set<string>();
  let projected = false;
  fc.features.forEach((f: unknown, i: number) => {
    const feature = f as { properties?: unknown; geometry?: { type?: unknown; coordinates?: unknown } | null };
    const properties = feature?.properties && typeof feature.properties === "object" ? (feature.properties as Record<string, unknown>) : null;
    if (properties && i < 200) {
      for (const k of Object.keys(properties)) {
        if (!seenProps.has(k)) {
          seenProps.add(k);
          props.push(k);
        }
      }
    }
    const g = feature?.geometry;
    if (!g || !Array.isArray(g.coordinates) || g.coordinates.length === 0) {
      skipped.push({ index: i + 1, reason: "noGeometry" });
      return;
    }
    if (g.type !== "Polygon" && g.type !== "MultiPolygon") {
      skipped.push({ index: i + 1, reason: "notPolygon" });
      return;
    }
    if (i < 20) {
      const p = firstPosition(g.coordinates);
      if (p && (Math.abs(p[0] as number) > 180 || Math.abs(p[1] as number) > 90)) projected = true;
    }
    features.push({ type: "Feature", properties, geometry: { type: g.type, coordinates: g.coordinates } });
  });
  return { features, skipped, total: fc.features.length, properties: props, projected };
}

/**
 * Most specific OCHA COD-AB p-code property (`ADM3_PCODE` before `ADM2_PCODE`...), else a usual code name, else
 * the first property. The level follows the COD-AB number (1 region, 2 district, 3 commune).
 */
export function guessBoundaryCode(properties: string[]): { property: string | null; level: AdminLevel | null } {
  let best: { property: string; n: number } | null = null;
  for (const p of properties) {
    const m = /^adm(\d)_?pcode$/i.exec(p);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 3 && (!best || n > best.n)) best = { property: p, n };
    }
  }
  if (best) return { property: best.property, level: LEVELS[best.n - 1] ?? null };
  const keys = properties.map(headerKey);
  for (const c of ["nationalcode", "pcode", "code"]) {
    const i = keys.indexOf(c);
    if (i >= 0) return { property: properties[i] as string, level: null };
  }
  return { property: properties[0] ?? null, level: null };
}

export function featureCode(f: BoundaryFeature, property: string): string {
  const v = f.properties?.[property];
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

export interface BoundaryMatch {
  matched: string[];
  /** Codes of the file that no unit of the level carries. */
  unmatched: string[];
  /** Features without a value in the code property. */
  withoutCode: number;
  /** Codes present on more than one feature (joined into one MultiPolygon by `mergeByCode` before sending). */
  duplicates: string[];
  /** Units of the level that no feature covers. */
  missing: string[];
}

export function matchBoundaryCodes(features: BoundaryFeature[], property: string, unitCodes: Iterable<string>): BoundaryMatch {
  const known = new Set(unitCodes);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const matched: string[] = [];
  const unmatched: string[] = [];
  let withoutCode = 0;
  for (const f of features) {
    const code = featureCode(f, property);
    if (!code) {
      withoutCode++;
      continue;
    }
    if (seen.has(code)) {
      duplicates.add(code);
      continue;
    }
    seen.add(code);
    (known.has(code) ? matched : unmatched).push(code);
  }
  const missing = [...known].filter((c) => !seen.has(c));
  return { matched, unmatched, withoutCode, duplicates: [...duplicates], missing };
}

/**
 * Joins the features that share a code into one MultiPolygon (islands are often separate features in a
 * shapefile). Without this, each feature would overwrite the previous geometry of the unit on the server.
 * Features without a code are kept as they are (the server reports them).
 */
export function mergeByCode(features: BoundaryFeature[], property: string): BoundaryFeature[] {
  const out: BoundaryFeature[] = [];
  const byCode = new Map<string, BoundaryFeature>();
  const polygons = (g: BoundaryFeature["geometry"]): unknown[] => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
  for (const f of features) {
    const code = featureCode(f, property);
    const first = code ? byCode.get(code) : undefined;
    if (!first) {
      const copy: BoundaryFeature = { type: "Feature", properties: f.properties, geometry: f.geometry };
      if (code) byCode.set(code, copy);
      out.push(copy);
      continue;
    }
    first.geometry = { type: "MultiPolygon", coordinates: [...polygons(first.geometry), ...polygons(f.geometry)] };
  }
  return out;
}

/** Splits features into requests under both the feature-count and the byte limits. */
export function chunkFeatures(
  features: BoundaryFeature[],
  maxFeatures: number = LIMITS.featuresPerRequest,
  maxBytes: number = LIMITS.boundaryBytesPerRequest,
): BoundaryFeature[][] {
  const out: BoundaryFeature[][] = [];
  let current: BoundaryFeature[] = [];
  let bytes = 0;
  for (const f of features) {
    const size = JSON.stringify(f).length;
    if (current.length > 0 && (current.length >= maxFeatures || bytes + size > maxBytes)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(f);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

// ---- Sites ----------------------------------------------------------------------------------------------------

export const SITE_FIELDS = ["code", "name", "type", "latitude", "longitude", "unitCode", "iomCode", "dhis2OrgUnitId"] as const;
export type SiteField = (typeof SITE_FIELDS)[number];
export type SiteMapping = Record<SiteField, number>;

export function guessSiteMapping(headers: string[]): SiteMapping {
  return {
    code: guessColumn(headers, ["code", "sitecode", "codesite", "pcode"]),
    name: guessColumn(headers, ["name", "nom", "sitename", "nomsite", "libelle"]),
    type: guessColumn(headers, ["type", "sitetype", "typesite", "categorie", "category"]),
    latitude: guessColumn(headers, ["latitude", "lat", "y"]),
    longitude: guessColumn(headers, ["longitude", "lon", "long", "lng", "x"]),
    unitCode: guessColumn(headers, ["unitcode", "codeunite", "admincode", "communecode", "codecommune", "adm3pcode", "parentcode"]),
    iomCode: guessColumn(headers, ["iomcode", "codeoim", "codeiom", "dtmcode"]),
    dhis2OrgUnitId: guessColumn(headers, ["dhis2orgunitid", "dhis2", "dhis2id", "orgunit"]),
  };
}

const TYPE_WORDS: Record<string, SiteType> = {
  pointofentry: "point_of_entry", poe: "point_of_entry", pointdentree: "point_of_entry", pointentree: "point_of_entry",
  flowmonitoringpoint: "flow_monitoring_point", fmp: "flow_monitoring_point", pointdesuividesflux: "flow_monitoring_point",
  pointdesuivi: "flow_monitoring_point", pointsuiviflux: "flow_monitoring_point",
  healthfacility: "health_facility", formationsanitaire: "health_facility", centredesante: "health_facility", csb: "health_facility", fosa: "health_facility",
  other: "other", autre: "other",
};

/** Site type written in a cell (enum value, French or English wording); empty is "other"; unknown is null. */
export function parseSiteType(value: string): SiteType | null {
  if (!value.trim()) return "other";
  return TYPE_WORDS[headerKey(value)] ?? null;
}

/** Decimal degrees, accepting a decimal comma (`-18,91`). NaN when not a number. */
export function parseCoordinate(value: string): number {
  const v = value.trim().replace(",", ".");
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : Number.NaN;
}

export interface SiteDraft {
  line: number;
  code: string;
  name: string;
  type: SiteType;
  latitude: number;
  longitude: number;
  unitCode?: string;
  iomCode?: string;
  dhis2OrgUnitId?: string;
}

export function buildSitesFromCsv(table: CsvTable, mapping: SiteMapping): { rows: SiteDraft[]; issues: RowIssue[]; rejected: number } {
  const issues: RowIssue[] = [];
  const rows: SiteDraft[] = [];
  const seen = new Set<string>();
  for (const r of table.rows) {
    const before = issues.length;
    const line = r.line;
    const code = cell(r.cells, mapping.code);
    const name = cell(r.cells, mapping.name);
    const typeText = cell(r.cells, mapping.type);
    const type = parseSiteType(typeText);
    const latText = cell(r.cells, mapping.latitude);
    const lonText = cell(r.cells, mapping.longitude);
    const latitude = parseCoordinate(latText);
    const longitude = parseCoordinate(lonText);
    const unitCode = cell(r.cells, mapping.unitCode);
    const iomCode = cell(r.cells, mapping.iomCode);
    const dhis2 = cell(r.cells, mapping.dhis2OrgUnitId);
    if (!code) issues.push({ line, key: "codeMissing" });
    if (!name) issues.push({ line, key: "nameMissing" });
    else if (name.length > LIMITS.text) issues.push({ line, key: "tooLong", value: name.slice(0, 40) });
    for (const v of [code, unitCode, iomCode, dhis2]) if (v.length > LIMITS.code) issues.push({ line, key: "tooLong", value: v.slice(0, 40) });
    if (!type) issues.push({ line, key: "typeInvalid", value: typeText });
    if (!latText || !lonText) issues.push({ line, key: "coordinatesMissing" });
    else if (!(latitude >= -90 && latitude <= 90) || !(longitude >= -180 && longitude <= 180)) issues.push({ line, key: "coordinatesInvalid", value: `${latText} ${lonText}` });
    if (code) {
      // Ingestion resolves site codes case-insensitively: two rows differing by case would be the same site.
      const k = code.toLowerCase();
      if (seen.has(k)) issues.push({ line, key: "duplicateCode", value: code });
      else seen.add(k);
    }
    if (issues.length > before || !type) continue;
    rows.push({
      line,
      code,
      name,
      type,
      latitude,
      longitude,
      ...(unitCode ? { unitCode } : {}),
      ...(iomCode ? { iomCode } : {}),
      ...(dhis2 ? { dhis2OrgUnitId: dhis2 } : {}),
    });
  }
  return { rows, issues, rejected: table.rows.length - rows.length };
}

export interface ExistingSite {
  id: string;
  code: string;
  name: string;
  type: string;
  latitude: number;
  longitude: number;
  unitId: string | null;
  iomCode: string | null;
  dhis2OrgUnitId: string | null;
}

export interface SitePatch {
  name?: string;
  type?: SiteType;
  latitude?: number;
  longitude?: number;
  unitId?: string;
  iomCode?: string;
  dhis2OrgUnitId?: string;
}

export type SitePlanItem =
  | { action: "create"; draft: SiteDraft; unitId: string | null }
  | { action: "update"; draft: SiteDraft; siteId: string; patch: SitePatch }
  | { action: "unchanged"; draft: SiteDraft; siteId: string }
  | { action: "error"; draft: SiteDraft; issue: RowIssue };

/**
 * What the import would do for each valid row: create (unknown code), update (only the fields that differ), or
 * nothing. Codes are compared case-insensitively, as ingestion resolves them. A unit code must name exactly one
 * unit of the reference.
 */
export function planSites(rows: SiteDraft[], existing: ExistingSite[], unitCodes: { id: string; code: string }[]): SitePlanItem[] {
  const byCode = new Map(existing.map((s) => [s.code.toLowerCase(), s]));
  const units = new Map<string, string[]>();
  for (const u of unitCodes) units.set(u.code, [...(units.get(u.code) ?? []), u.id]);
  return rows.map((draft): SitePlanItem => {
    let unitId: string | null = null;
    if (draft.unitCode) {
      const ids = units.get(draft.unitCode) ?? [];
      if (ids.length === 0) return { action: "error", draft, issue: { line: draft.line, key: "unitUnknown", value: draft.unitCode } };
      if (ids.length > 1) return { action: "error", draft, issue: { line: draft.line, key: "unitAmbiguous", value: draft.unitCode } };
      unitId = ids[0] as string;
    }
    const site = byCode.get(draft.code.toLowerCase());
    if (!site) return { action: "create", draft, unitId };
    const patch: SitePatch = {};
    if (draft.name !== site.name) patch.name = draft.name;
    if (draft.type !== site.type) patch.type = draft.type;
    if (draft.latitude !== site.latitude) patch.latitude = draft.latitude;
    if (draft.longitude !== site.longitude) patch.longitude = draft.longitude;
    if (unitId && unitId !== site.unitId) patch.unitId = unitId;
    if (draft.iomCode && draft.iomCode !== site.iomCode) patch.iomCode = draft.iomCode;
    if (draft.dhis2OrgUnitId && draft.dhis2OrgUnitId !== site.dhis2OrgUnitId) patch.dhis2OrgUnitId = draft.dhis2OrgUnitId;
    return Object.keys(patch).length ? { action: "update", draft, siteId: site.id, patch } : { action: "unchanged", draft, siteId: site.id };
  });
}

// ---- Files ----------------------------------------------------------------------------------------------------

/** Reads a file as text with FileReader (works in every browser and in jsdom). */
export function readFileText(file: Blob, encoding?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("read"));
    reader.readAsText(file, encoding);
  });
}

/**
 * Reads a CSV that may come from Excel: UTF-8 first; when the text holds replacement characters (an ANSI file),
 * reads it again as Windows-1252. `legacyEncoding` tells the screen to mention it.
 */
export async function readCsvText(file: Blob): Promise<{ text: string; legacyEncoding: boolean }> {
  const text = await readFileText(file);
  if (!text.includes("�")) return { text, legacyEncoding: false };
  return { text: await readFileText(file, "windows-1252"), legacyEncoding: true };
}
