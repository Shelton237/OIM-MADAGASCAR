import type { AdminLevel, SiteType } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";
import type { BoundaryFeature, SitePatch } from "./import-model";

/** Client of the geographic reference endpoints (docs/api/ingestion.md, "Geographic reference" and "Monitoring sites"). */

export interface UnitImportRow {
  level: AdminLevel;
  name: string;
  nationalCode?: string;
  iomCode?: string;
  dhis2OrgUnitId?: string;
  parentCode?: string;
  aliases?: string[];
}

export interface UnitImportResult {
  created: number;
  updated: number;
  /** Absent on a server older than the console. */
  unchanged?: number;
  aliasesAdded: number;
  errors: { row: number; message: string }[];
  dryRun?: boolean;
}

export function importUnitRows(rows: UnitImportRow[], dryRun: boolean) {
  return apiFetch<UnitImportResult>("/units/import", { zone: "ingestion", method: "POST", body: { rows }, query: { dryRun: dryRun ? "true" : undefined } });
}

export interface UnitCode {
  id: string;
  level: AdminLevel;
  code: string;
  name: string;
  status: string;
  hasBoundary: boolean;
}

export function fetchUnitCodes(level?: AdminLevel, signal?: AbortSignal) {
  return apiFetch<{ items: UnitCode[] }>("/units/codes", { zone: "ingestion", query: { level }, signal });
}

export interface BoundaryMeta {
  name: string;
  source: string;
  vintage: string;
  licence?: string;
  level: AdminLevel;
  codeProperty: string;
  makeCurrent: boolean;
}

export interface BoundaryImportResult {
  boundarySetId: string;
  attached: number;
  unmatchedCodes: string[];
  sitesReassigned: number;
}

export function importBoundaryChunk(meta: BoundaryMeta, features: BoundaryFeature[], appendTo?: string) {
  return apiFetch<BoundaryImportResult>("/boundaries", { zone: "ingestion", method: "POST", body: { ...meta, features }, query: { appendTo } });
}

export interface GeoCoverage {
  levels: { level: AdminLevel; total: number; active: number; withBoundary: number; withoutBoundary: number; withoutCode: number }[];
  sites: { total: number; active: number; withoutUnit: number; withoutCoordinates: number };
  currentBoundarySet: { id: string; name: string; source: string; vintage: string } | null;
}

export function fetchCoverage(signal?: AbortSignal) {
  // The path avoids a "coverage" folder, which the repository ignores (test coverage reports).
  return apiFetch<GeoCoverage>("/units/completeness", { zone: "ingestion", signal });
}

export interface SiteRecord {
  id: string;
  code: string;
  name: string;
  type: SiteType;
  latitude: number;
  longitude: number;
  unitId: string | null;
  unitName: string | null;
  unitAssignment: "auto" | "manual" | "none";
  iomCode: string | null;
  dhis2OrgUnitId: string | null;
  active: boolean;
}

export function fetchSites(params: { q?: string; type?: string; limit: number; offset: number }, signal?: AbortSignal) {
  return apiFetch<{ items: SiteRecord[]; total: number }>("/sites", { zone: "ingestion", query: params, signal });
}

/** Every site (pages of 500, the API maximum), to compare an import file with the existing list. */
export async function fetchAllSites(signal?: AbortSignal): Promise<SiteRecord[]> {
  const out: SiteRecord[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await fetchSites({ limit: 500, offset }, signal);
    out.push(...page.items);
    if (page.items.length < 500 || out.length >= page.total) return out;
  }
}

export interface SiteCreate {
  code: string;
  name: string;
  type: SiteType;
  latitude: number;
  longitude: number;
  unitId?: string | null;
  iomCode?: string | null;
  dhis2OrgUnitId?: string | null;
}

export function createSite(body: SiteCreate) {
  return apiFetch<SiteRecord>("/sites", { zone: "ingestion", method: "POST", body });
}

export type SiteUpdate = Omit<SitePatch, "unitId" | "iomCode" | "dhis2OrgUnitId"> & {
  /** null: attach automatically by point in polygon. */
  unitId?: string | null;
  iomCode?: string | null;
  dhis2OrgUnitId?: string | null;
  active?: boolean;
};

export function updateSite(id: string, body: SiteUpdate) {
  return apiFetch<SiteRecord>(`/sites/${id}`, { zone: "ingestion", method: "PATCH", body });
}
