import type { DatasetState, ReportPeriod } from "@mdp/shared";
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

export interface Providers {
  indicators: IndicatorValueProvider;
  batches: ExportableBatchProvider;
}

const unavailable = (what: string) => () => {
  throw fail("provider_unavailable", "not_implemented", `${what} provider is not registered`);
};

let current: Providers = {
  indicators: { getValues: unavailable("Indicator value") },
  batches: { getRows: unavailable("Exportable batch") },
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
