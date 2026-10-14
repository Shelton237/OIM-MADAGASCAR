import type * as GeoJSON from "geojson";
import type { Classification, ChoroplethItem, ChoroplethResponse, IndicatorDef, SymbolItem, UnitInfo } from "../api/types";
import { buildLegend, computeBreaks, DEFAULT_CLASSIFICATION, MAX_CLASSES, slotOf, type Legend } from "./classify";
import { HIGH_PROVISIONAL, radiusFor, referenceCircles, type ReferenceCircle } from "./symbols";

/** Classification precedence: user choice, then the server answer, then the indicator configuration, then the default. */
export function resolveClassification(
  userChoice: Classification | null,
  response?: Pick<ChoroplethResponse, "classification"> | null,
  indicator?: Pick<IndicatorDef, "classification"> | null,
): Classification {
  return userChoice ?? response?.classification ?? indicator?.classification ?? DEFAULT_CLASSIFICATION;
}

/** Feature state pushed to the map for one boundary feature. */
export interface UnitState {
  /** Ramp slot 1 to 5; 0 without a value. */
  slot: number;
  /** 1 when the unit is drawn with the "no data" hatch (no value for a rate, or no data at all in the period). */
  nodata: 0 | 1;
  /** 0 none, 1 warning, 2 critical. */
  alert: 0 | 1 | 2;
  provisional: 0 | 1;
}

export interface UnitRow {
  code: string;
  name: string;
  value: number | null;
  /** Value of the preceding period of the same step, when the server gives it. */
  previousValue: number | null;
  slot: number;
  alertCount: number;
  alert: 0 | 1 | 2;
  state?: ChoroplethItem["state"];
  provisionalShare: number;
}

export interface ChoroplethModel {
  breaks: number[];
  legend: Legend | null;
  states: Record<string, UnitState>;
  rows: UnitRow[];
  noData: boolean;
}

export function alertLevel(item: { thresholdBreached?: boolean; alertSeverity?: "warning" | "critical" }): 0 | 1 | 2 {
  if (!item.thresholdBreached) return 0;
  return item.alertSeverity === "critical" ? 2 : 1;
}

/**
 * Classes of the fill and of the legend (one computation for both). Boundaries given by the server (computed over every
 * period, so colours do not jump while the time slider moves) are used as they are; a classification chosen by the user
 * (no `breaks`) is computed on the values of the displayed period.
 */
export function breaksFor(values: readonly number[], classification: Classification): number[] {
  const given = classification.breaks?.filter(Number.isFinite) ?? [];
  if (given.length > 0 && given.length < MAX_CLASSES) return computeBreaks([], { method: "manual", classes: given.length + 1, breaks: given });
  return computeBreaks(values, given.length >= MAX_CLASSES ? { ...classification, breaks: undefined, method: classification.method === "manual" ? "quantile" : classification.method } : classification);
}

/**
 * `kind` decides what a missing value means: for a count, no record is zero flow (plain land); for a rate, there is no data
 * (hatch). A period without any value is hatched everywhere.
 */
export function prepareChoropleth(
  response: ChoroplethResponse | undefined,
  units: readonly UnitInfo[],
  classification: Classification,
  kind: "count" | "rate" = "count",
): ChoroplethModel {
  const items = response?.items ?? [];
  const values = items.map((i) => i.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const breaks = breaksFor(values, classification);
  const empty = values.length === 0;
  const legend = buildLegend(values, breaks);
  const byCode = new Map(items.map((i) => [i.unitCode, i]));
  const states: Record<string, UnitState> = {};
  const rows: UnitRow[] = [];
  for (const unit of units) {
    const item = byCode.get(unit.code);
    const slot = slotOf(item?.value, breaks);
    const alert = item ? alertLevel(item) : 0;
    const provisionalShare = item?.provisionalShare ?? 0;
    const missing = item?.value === null || item?.value === undefined;
    states[unit.code] = { slot, nodata: missing && (empty || kind === "rate") ? 1 : 0, alert, provisional: item && provisionalShare >= 1 ? 1 : 0 };
    rows.push({
      code: unit.code,
      name: unit.name,
      value: item?.value ?? null,
      previousValue: item?.previousValue ?? null,
      slot,
      alertCount: item?.alertCount ?? (alert > 0 ? 1 : 0),
      alert,
      state: item?.state,
      provisionalShare,
    });
  }
  return { breaks, legend, states, rows, noData: empty };
}

export interface SymbolsModel {
  collection: GeoJSON.FeatureCollection<GeoJSON.Point>;
  maxValue: number;
  references: ReferenceCircle[];
}

/** One symbol per site; `onDark` marks symbols over the two darkest classes, which get an extra light outline. */
export function prepareSymbols(items: readonly SymbolItem[], slotByUnit: Readonly<Record<string, UnitState>>): SymbolsModel {
  const maxValue = items.reduce((m, i) => Math.max(m, i.value), 0);
  const features: GeoJSON.Feature<GeoJSON.Point>[] = items
    .filter((i) => Number.isFinite(i.lon) && Number.isFinite(i.lat))
    .map((i): GeoJSON.Feature<GeoJSON.Point> => {
      const slot = slotByUnit[i.unitCode]?.slot ?? 0;
      const alert = i.alertCount && i.alertCount > 0 ? (i.alertSeverity === "critical" ? 2 : 1) : 0;
      return {
        type: "Feature" as const,
        id: i.siteId,
        geometry: { type: "Point" as const, coordinates: [i.lon, i.lat] },
        properties: {
          siteId: i.siteId,
          name: i.name,
          unitCode: i.unitCode,
          value: i.value,
          r: radiusFor(i.value, maxValue),
          symbol: i.symbol ?? "circle",
          onDark: slot >= 4 ? 1 : 0,
          provHigh: (i.provisionalShare ?? 0) >= HIGH_PROVISIONAL ? 1 : 0,
          alert,
        },
      };
    })
    // A zero value is not drawn (its radius would be arbitrary), but stays listed in the table.
    .filter((f) => (f.properties?.r as number) > 0);
  return { collection: { type: "FeatureCollection", features }, maxValue, references: referenceCircles(maxValue) };
}
