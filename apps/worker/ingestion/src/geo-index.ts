import type { Executor } from "@mdp/db";
import { loadGeoIndex, type GeoIndex } from "./geo-resolve";

/** Shared (cached for 30 s) reference index used by the ingestion pipeline. */
export function getGeoIndexFor(db: Executor, countryId: string): Promise<GeoIndex> {
  return loadGeoIndex(db, countryId);
}
