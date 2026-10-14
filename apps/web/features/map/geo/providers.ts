import type * as GeoJSON from "geojson";
import type { AdminLevel, GeoMeta, GeoProvider, GeoSourceSpec, UnitInfo } from "../api/types";
import { unitsFromFeatures } from "../lib/geo";

/**
 * Boundary providers. The map only talks to the GeoProvider interface, so the demonstration GeoJSON can be replaced
 * by the authoritative boundary tiles (source and vintage recorded per R-GEO-4, question Q15) without touching the components.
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

/**
 * Default provider. NEXT_PUBLIC_MAP_PMTILES_URL switches to self-hosted vector tiles; otherwise the demonstration GeoJSON is used.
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
  return createStaticGeoJsonProvider();
}
