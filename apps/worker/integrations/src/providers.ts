import type { DatasetState, ReportLocale, ReportPeriod } from "@mdp/shared";
import { fail } from "./errors";

/**
 * Interfaces towards the parts of the platform built by other agents. The integrations area only depends on
 * these two contracts; the real implementations (analytics aggregates, validated batches) are registered at
 * start-up with `registerProviders`. Until then a clear 501 is returned instead of fake data.
 */

export interface IndicatorMeta {
  code: string;
  label: string;
  unit?: string;
}

/** One aggregate value of an indicator for a geography and a period. Never an individual record (R-RP-7). */
export interface IndicatorValue {
  indicatorCode: string;
  geographyCode: string;
  geographyName: string;
  /**
   * What `geographyCode` designates: an administrative unit (default), a monitoring site, or a category of a
   * breakdown indicator (e.g. a region of origin). Drives the report loops by_geo, by_site and by_cat.
   */
  geographyKind?: "unit" | "site" | "category";
  periodStart: string;
  periodEnd: string;
  value: number | null;
  /**
   * Number of records behind the value when the provider knows it (for ratios and shares). Used for small-cell
   * suppression of the AI payload: below the project's minimum cell size the value is not sent.
   */
  base?: number | null;
  /** Small cell hidden by the provider (value null): below the project's minimum cell size, or secondary suppression. */
  suppressed?: boolean;
  dataState: DatasetState;
  batchId?: string;
}

export interface ValuesQuery {
  projectId: string;
  period: ReportPeriod;
  geographyCodes?: string[];
  indicatorCodes?: string[];
  /** Only values whose data state is in this list may be returned. */
  states: DatasetState[];
}

export interface ValuesResult {
  indicators: IndicatorMeta[];
  values: IndicatorValue[];
  /** ISO timestamp of the data cut-off (latest validation / aggregate computation used). Never "now". */
  dataAsOf: string;
  batchIds: string[];
}

/** Supplies indicator aggregates for reports. Backed by the analytics aggregates tables. */
export interface IndicatorValueProvider {
  getValues(query: ValuesQuery): Promise<ValuesResult>;
}

export interface ExportableRow {
  indicatorCode: string;
  /** Platform administrative unit code. */
  unitCode: string;
  unitName: string;
  /** Target organisation unit id when the geographic reference carries one (dhis2OrgUnitId). */
  externalUnitId?: string | null;
  periodStart: string;
  periodEnd: string;
  value: number | null;
  /** Number of records behind the value, for small-cell suppression. */
  base?: number | null;
  /** Small cell hidden by the provider: never transmitted (export reason "suppressed"). */
  suppressed?: boolean;
  dataState: DatasetState;
  batchId?: string;
}

export interface ExportQuery {
  projectId: string;
  period: ReportPeriod;
  unitCodes?: string[];
  indicatorCodes?: string[];
  states: DatasetState[];
}

/** Supplies batches of values eligible for export (validated/published by default, R-VW-4). */
export interface ExportableBatchProvider {
  /** States the project's workflow configuration allows to leave the platform; the target's own list is intersected with it. */
  getProjectExportableStates?(projectId: string): Promise<DatasetState[] | null>;
  getRows(query: ExportQuery): Promise<ExportableRow[]>;
}

/** Daily series of indicators for a figure of the report (whole scope, or one monitoring site by its code). */
export interface SeriesQuery {
  projectId: string;
  period: ReportPeriod;
  indicatorCodes: string[];
  siteCode?: string;
  states: DatasetState[];
}
export interface SeriesResult {
  series: { code: string; label: string; points: { x: string; y: number | null }[] }[];
  dataAsOf: string;
}

/** Categories of a breakdown indicator (e.g. regions of origin) with the base they are a share of. */
export interface BreakdownQuery {
  projectId: string;
  period: ReportPeriod;
  indicatorCode: string;
  siteCode?: string;
  states: DatasetState[];
}
export interface BreakdownResult {
  label: string;
  /** Number of records the categories are shares of (respondents, movements...), null when there is none. */
  base: number | null;
  categories: { code: string; label: string; value: number }[];
  dataAsOf: string;
}

/** Threshold alerts whose evaluation window overlaps the period (report loop `{#alerts}`). */
export interface AlertsQuery {
  projectId: string;
  period: ReportPeriod;
  /** Language of the labels; the implementation falls back to French when an indicator has no name in it. */
  locale: ReportLocale;
}
export interface ReportAlert {
  indicatorCode: string;
  /** Indicator name in the requested language (falls back to French). */
  indicatorLabel: string;
  severity: "warning" | "critical";
  status: "open" | "acknowledged" | "resolved";
  /** Unit or site the alert is about (aggregate level, never a person). */
  targetName: string | null;
  value: number | null;
  baseline: number | null;
  changePct: number | null;
  windowStart: string;
  windowEnd: string;
  raisedAt: string;
}

/** Active indicators of a project, for the placeholder catalogue of the Reports screen. */
export interface IndicatorCatalogEntry {
  code: string;
  label: string;
  unit: string | null;
  kind: "count" | "sum" | "ratio" | "breakdown";
}

/** Aggregates the structured report preview needs besides plain indicator values. Aggregates only (R-RP-7). */
export interface ReportDataProvider {
  getSeries(query: SeriesQuery): Promise<SeriesResult>;
  getBreakdown(query: BreakdownQuery): Promise<BreakdownResult>;
  /** Optional: without it the `{#alerts}` loop is empty. */
  getAlerts?(query: AlertsQuery): Promise<ReportAlert[]>;
  /** Optional: without it the catalogue lists the metadata, loops and charts without indicator codes. */
  listIndicators?(query: { projectId: string; locale: ReportLocale }): Promise<IndicatorCatalogEntry[]>;
}

export interface Providers {
  indicators: IndicatorValueProvider;
  batches: ExportableBatchProvider;
  report: ReportDataProvider;
}

const unavailable = (what: string) => () => {
  throw fail("provider_unavailable", "not_implemented", `${what} provider is not registered`);
};

let current: Providers = {
  indicators: { getValues: unavailable("Indicator value") },
  batches: { getRows: unavailable("Exportable batch") },
  report: { getSeries: unavailable("Report series"), getBreakdown: unavailable("Report breakdown") },
};

let registered = false;

export function registerProviders(p: Partial<Providers>): void {
  current = { ...current, ...p };
  registered = true;
}

/** True once a data provider has been registered (the web routes register the analytics providers lazily when none is). */
export function hasRegisteredProviders(): boolean {
  return registered;
}

export function getProviders(): Providers {
  return current;
}
