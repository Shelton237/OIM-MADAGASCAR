import type { DatasetState, PeriodType, ReportPeriod, Transform } from "@mdp/shared";
import { sha256 } from "../crypto";
import type { ExportableRow } from "../providers";
import { suppressSmallCells } from "../suppression";
import { formatPeriodId } from "./periods";

/** Generic export pipeline (R-IO-1): selection, mapping, transformation. Pure and deterministic. */

export interface MappingConfig {
  indicatorCode: string;
  targetElement: string;
  targetOptions: Record<string, string>;
  transform: Transform;
  enabled: boolean;
}

export interface ExportPoint {
  indicatorCode: string;
  unitCode: string;
  element: string;
  /** Target organisation unit id. */
  unit: string;
  period: string;
  value: number;
  options: Record<string, string>;
  /** Identity of the data point in the target: element, unit, period, options. */
  pointKey: string;
  valueHash: string;
}

/**
 * `target_conflict`: two source values (two indicators mapped to the same element and options, or two units mapped to
 * the same target unit) would land on the same data point. Neither is sent, rather than one silently replacing the
 * other: the mappings must be corrected.
 */
export type ExcludeReason = "state_not_exportable" | "no_mapping" | "unit_not_mapped" | "no_value" | "period_mismatch" | "suppressed" | "target_conflict";
export interface Excluded {
  indicatorCode: string;
  unitCode: string;
  reason: ExcludeReason;
}

export function applyTransform(value: number, t: Transform): number {
  let v = value * (t.scale ?? 1);
  if (t.integer) return Math.round(v);
  if (t.decimals !== undefined) {
    const f = 10 ** t.decimals;
    v = Math.round((v + Number.EPSILON) * f) / f;
  }
  return v;
}

export interface BuildInput {
  rows: ExportableRow[];
  mappings: MappingConfig[];
  /** unit code -> target unit; the unit mapping table takes precedence over the reference data attribute. */
  unitMap: Map<string, string>;
  period: ReportPeriod;
  periodType?: PeriodType;
  exportableStates: readonly DatasetState[];
  /**
   * Minimum cell size of the project (R-NF-15). Rows flagged `suppressed` by the provider, rows whose base is below it
   * and the secondary cell of each indicator are never transmitted (reason "suppressed").
   */
  minCellSize?: number;
}

export function buildPoints(input: BuildInput): { points: ExportPoint[]; excluded: Excluded[] } {
  const states = new Set<string>(input.exportableStates);
  const maps = new Map(input.mappings.filter((m) => m.enabled).map((m) => [m.indicatorCode, m]));
  const period = formatPeriodId(input.period, input.periodType);
  const excluded: Excluded[] = [];
  const byKey = new Map<string, ExportPoint>();
  const conflicts = new Map<string, ExportPoint[]>();

  // Defence in depth: the provider already suppresses; applied again here per indicator (same rule, idempotent).
  const rows = suppressSmallCells(input.rows, input.minCellSize ?? 0, (r) => r.indicatorCode);
  for (const r of rows) {
    const ex = (reason: ExcludeReason) => excluded.push({ indicatorCode: r.indicatorCode, unitCode: r.unitCode, reason });
    if (r.suppressed) {
      ex("suppressed");
      continue;
    }
    // R-VW-4: enforced here again, whatever the provider returned.
    if (!states.has(r.dataState)) {
      ex("state_not_exportable");
      continue;
    }
    if (r.periodStart !== input.period.start || r.periodEnd !== input.period.end) {
      ex("period_mismatch");
      continue;
    }
    const m = maps.get(r.indicatorCode);
    if (!m) {
      ex("no_mapping");
      continue;
    }
    if (r.value === null || !Number.isFinite(r.value)) {
      ex("no_value");
      continue;
    }
    const unit = input.unitMap.get(r.unitCode) ?? r.externalUnitId ?? null;
    if (!unit) {
      ex("unit_not_mapped");
      continue;
    }
    const value = applyTransform(r.value, m.transform);
    const options = Object.fromEntries(Object.entries(m.targetOptions).sort(([a], [b]) => (a < b ? -1 : 1)));
    const pointKey = [m.targetElement, unit, period, JSON.stringify(options)].join("|");
    const point: ExportPoint = {
      indicatorCode: r.indicatorCode,
      unitCode: r.unitCode,
      element: m.targetElement,
      unit,
      period,
      value,
      options,
      pointKey,
      valueHash: sha256(String(value)),
    };
    const first = byKey.get(pointKey);
    if (first) {
      // Same data point twice: keep both aside, send neither (see ExcludeReason).
      conflicts.set(pointKey, [...(conflicts.get(pointKey) ?? [first]), point]);
      continue;
    }
    byKey.set(pointKey, point);
  }
  for (const [key, colliding] of conflicts) {
    byKey.delete(key);
    for (const c of colliding) excluded.push({ indicatorCode: c.indicatorCode, unitCode: c.unitCode, reason: "target_conflict" });
  }
  const points = [...byKey.values()].sort((a, b) => (a.pointKey < b.pointKey ? -1 : a.pointKey > b.pointKey ? 1 : 0));
  excluded.sort((a, b) => a.reason.localeCompare(b.reason) || a.indicatorCode.localeCompare(b.indicatorCode) || a.unitCode.localeCompare(b.unitCode));
  return { points, excluded };
}
