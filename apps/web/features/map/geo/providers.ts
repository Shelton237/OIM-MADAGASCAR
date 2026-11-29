import type * as GeoJSON from "geojson";
import type { AdminLevel, GeoMeta, GeoProvider, GeoSourceSpec, UnitInfo } from "../api/types";
import { unitsFromFeatures } from "../lib/geo";

/**
 * Boundary providers. The map only talks to the GeoProvider interface: imported boundaries from the reference data,
 * self-hosted vector tiles, or the demonstration GeoJSON (source and vintage shown per R-GEO-4, question Q15).
 */
async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return (await res.json()) as T;
}

const PLURAL: Record<AdminLevel, string> = { region: "regions", district: "districts", commune: "communes" };

export interface StaticGeoJsonOptions {
  /** Directory served by the application, default "/geo". */
  baseUrl?: string;
  /** File prefix: files are named "<prefix>-<levels>.geojson" and "<prefix>-meta.json". */
  prefix?: string;
}

/** Simplified GeoJSON files in apps/web/public/geo/. Used for the provisional demonstration set. */
export function createStaticGeoJsonProvider({ baseUrl = "/geo", prefix = "demo" }: StaticGeoJsonOptions = {}): GeoProvider {
  const collections = new Map<AdminLevel, Promise<GeoJSON.FeatureCollection>>();
  let meta: Promise<GeoMeta> | null = null;
  let land: Promise<GeoJSON.FeatureCollection> | null = null;
  let context: Promise<GeoJSON.FeatureCollection> | null = null;

  const collection = (level: AdminLevel) => {
    let p = collections.get(level);
    if (!p) {
      p = fetchJson<GeoJSON.FeatureCollection>(`${baseUrl}/${prefix}-${PLURAL[level]}.geojson`);
      p.catch(() => collections.delete(level));
      collections.set(level, p);
    }
    return p;
  };

  return {
    getMeta() {
      meta ??= fetchJson<GeoMeta>(`${baseUrl}/${prefix}-meta.json`).catch((e) => {
        meta = null;
        throw e;
      });
      return meta;
    },
    async getSource(level): Promise<GeoSourceSpec> {
      return { kind: "geojson", data: await collection(level) };
    },
    async getUnits(level): Promise<UnitInfo[]> {
      return unitsFromFeatures(await collection(level));
    },
    async getLand() {
      const m = await this.getMeta();
      if (!m.landUrl) return null;
      land ??= fetchJson<GeoJSON.FeatureCollection>(m.landUrl).catch((e) => {
        land = null;
        throw e;
      });
      return land;
    },
    async getContext() {
      const m = await this.getMeta();
      if (!m.contextUrl) return null;
      context ??= fetchJson<GeoJSON.FeatureCollection>(m.contextUrl).catch((e) => {
        context = null;
        throw e;
      });
      return context;
    },
  };
}

export interface PmtilesGeoOptions {
  /** Same-origin URL of the self-hosted archive, e.g. "/tiles/mg-admin.pmtiles". */
  archiveUrl: string;
  /** Source layer name per level inside the archive. */
  layers: Partial<Record<AdminLevel, string>>;
  /** JSON files listing the units of a level ([{code, name, parentCode, centroid, bbox}]), generated with the tiles. */
  unitsUrl: (level: AdminLevel) => string;
  metaUrl: string;
}

/** Vector tiles for production (commune level is too heavy for GeoJSON). Requires the pmtiles protocol, registered by the canvas. */
export function createPmtilesGeoProvider(options: PmtilesGeoOptions): GeoProvider {
  const units = new Map<AdminLevel, Promise<UnitInfo[]>>();
  let meta: Promise<GeoMeta> | null = null;
  const readMeta = () =>
    (meta ??= fetchJson<GeoMeta>(options.metaUrl).catch((e) => {
      meta = null;
      throw e;
    }));
  const optional = async (pick: (m: GeoMeta) => string | undefined) => {
    const url = pick(await readMeta());
    return url ? fetchJson<GeoJSON.FeatureCollection>(url) : null;
  };
  return {
    getMeta: readMeta,
    getLand: () => optional((m) => m.landUrl),
    getContext: () => optional((m) => m.contextUrl),
    async getSource(level): Promise<GeoSourceSpec> {
      const sourceLayer = options.layers[level];
      if (!sourceLayer) throw new Error(`No tile layer for level ${level}`);
      return { kind: "vector", url: `pmtiles://${options.archiveUrl}`, sourceLayer };
    },
    getUnits(level) {
      let p = units.get(level);
      if (!p) {
        p = fetchJson<UnitInfo[]>(options.unitsUrl(level));
        p.catch(() => units.delete(level));
        units.set(level, p);
      }
      return p;
    },
  };
}

interface ReferenceBoundaryMeta {
  available: boolean;
  source?: string;
  vintage?: string;
  levels?: AdminLevel[];
}

export interface ReferenceGeoOptions {
  /** Base URL of the boundary API, default "/api/analytics/map/boundaries". */
  apiUrl?: string;
  /** Used when no polygon was imported for the country (and for the geographic context). */
  fallback?: GeoProvider;
}

/**
 * Boundaries imported into the reference data (POST /api/ingestion/boundaries), served by
 * GET /api/analytics/map/boundaries[/:level] with the source and vintage of the boundary set (R-GEO-4, R-MP-1).
 * When nothing was imported, every call goes to the fallback (the demonstration outlines, marked "indicative").
 * The demonstration coast line is not drawn under imported polygons (it would not match them); the geographic
 * context (neighbouring land, cities) of the fallback is kept.
 */
export function createReferenceGeoProvider({ apiUrl = "/api/analytics/map/boundaries", fallback = createStaticGeoJsonProvider() }: ReferenceGeoOptions = {}): GeoProvider {
  let reference: Promise<ReferenceBoundaryMeta> | null = null;
  const collections = new Map<AdminLevel, Promise<GeoJSON.FeatureCollection>>();
  const readReference = () =>
    (reference ??= fetchJson<ReferenceBoundaryMeta>(apiUrl).catch(() => {
      // Boundary API unavailable: demonstration outlines, retried at the next call.
      reference = null;
      return { available: false } as ReferenceBoundaryMeta;
    }));
  const collection = (level: AdminLevel) => {
    let p = collections.get(level);
    if (!p) {
      p = fetchJson<GeoJSON.FeatureCollection>(`${apiUrl}/${level}`);
      p.catch(() => collections.delete(level));
      collections.set(level, p);
    }
    return p;
  };
  return {
    async getMeta(): Promise<GeoMeta> {
      const r = await readReference();
      if (!r.available) return fallback.getMeta();
      const context = await fallback
        .getMeta()
        .then((m) => m.contextUrl)
        .catch(() => undefined);
      return { provisional: false, source: r.source ?? "", vintage: r.vintage ?? "", levels: r.levels ?? [], ...(context ? { contextUrl: context } : {}) };
    },
    async getSource(level): Promise<GeoSourceSpec> {
      if (!(await readReference()).available) return fallback.getSource(level);
      return { kind: "geojson", data: await collection(level) };
    },
    async getUnits(level): Promise<UnitInfo[]> {
      if (!(await readReference()).available) return fallback.getUnits(level);
      return unitsFromFeatures(await collection(level));
    },
    async getLand() {
      if ((await readReference()).available) return null;
      return (await fallback.getLand?.()) ?? null;
    },
    async getContext() {
      return (await fallback.getContext?.()) ?? null;
    },
  };
}

/**
 * Default provider. NEXT_PUBLIC_MAP_PMTILES_URL switches to self-hosted vector tiles (commune level of a whole
 * country); otherwise the boundaries imported into the reference data, and the demonstration GeoJSON until then.
 * The layer names below are the ones the tile build is expected to produce (one layer per level).
 */
export function createDefaultGeoProvider(): GeoProvider {
  const archive = process.env.NEXT_PUBLIC_MAP_PMTILES_URL;
  if (archive) {
    return createPmtilesGeoProvider({
      archiveUrl: archive,
      layers: { region: "region", district: "district", commune: "commune" },
      unitsUrl: (level) => `/geo/units-${level}.json`,
      metaUrl: "/geo/meta.json",
    });
  }
  return createReferenceGeoProvider();
}
