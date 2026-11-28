import { FILTER_KEYS, type FilterKey, type FilterSet, type PeriodFilter, type PeriodPreset, type QuerySpec, type WidgetConfig } from "../types";

const DAY_MS = 86_400_000;
const PRESET_DAYS: Record<Exclude<PeriodPreset, "all">, number> = { last7: 7, last30: 30, last90: 90, last365: 365 };

/**
 * Widget filters override dashboard filters key by key (R-DB-4). A key that is `undefined` on the widget is
 * inherited; any defined value, including an empty list ("all sites"), wins.
 */
export function effectiveFilters(globalFilters: FilterSet, widgetFilters: FilterSet): FilterSet {
  const out: FilterSet = {};
  for (const key of FILTER_KEYS) {
    const value = widgetFilters[key] !== undefined ? widgetFilters[key] : globalFilters[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** Keys on which a widget differs from the dashboard (shown as a "local filter" marker, 01 section 5.3). */
export function overriddenKeys(widgetFilters: FilterSet): FilterKey[] {
  return FILTER_KEYS.filter((key) => widgetFilters[key] !== undefined);
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Turns a stored period into concrete dates. Presets are relative to `now`, so a saved dashboard never goes stale. */
export function resolvePeriod(period: PeriodFilter | undefined, now: Date = new Date()): { from?: string; to?: string } {
  if (!period) return {};
  if (period.kind === "range") return { from: period.from || undefined, to: period.to || undefined };
  if (period.preset === "all") return {};
  const to = now.getTime();
  return { from: isoDate(to - (PRESET_DAYS[period.preset] - 1) * DAY_MS), to: isoDate(to) };
}

/** Dates of the round in focus (shell context). When set, no figure may leave this window. */
export interface PeriodScope {
  from: string;
  to: string;
}

/**
 * Restricts a resolved period to the round in focus: the result is the intersection of both. A period that lies
 * entirely outside the round cannot be shown as is (it would display figures of another round under the round's
 * name): a single day becomes the last day of the round, any other period becomes the round itself.
 */
export function scopePeriod(period: { from?: string; to?: string }, scope: PeriodScope | null | undefined): { from?: string; to?: string } {
  if (!scope) return period;
  const from = period.from && period.from > scope.from ? period.from : scope.from;
  const to = period.to && period.to < scope.to ? period.to : scope.to;
  if (from <= to) return { from, to };
  const singleDay = Boolean(period.from) && period.from === period.to;
  return singleDay ? { from: scope.to, to: scope.to } : { from: scope.from, to: scope.to };
}

/** Round of the shell context as a scope; a round without both dates restricts nothing. */
export function roundScope(round: { from?: string; to?: string } | null | undefined): PeriodScope | null {
  return round?.from && round.to ? { from: round.from, to: round.to } : null;
}

/**
 * Window of a map that follows the same period as the figures beside it: the period of the view restricted to the
 * round in focus, by the very rule the widgets use. Null when neither bounds the dates on both sides: the map then
 * shows all its data.
 */
export function mapWindow(period: PeriodFilter | undefined, scope: PeriodScope | null | undefined, now: Date = new Date()): PeriodScope | null {
  const { from, to } = scopePeriod(resolvePeriod(period, now), scope);
  return from && to ? { from, to } : null;
}

/** Builds the analytics query of a widget from the dashboard filters and the widget settings. */
export function buildSpec(
  projectId: string,
  widget: Pick<WidgetConfig, "indicatorId" | "groupBy" | "groupField" | "step" | "filters"> & { options?: Pick<WidgetConfig["options"], "compareDays"> },
  globalFilters: FilterSet,
  now: Date = new Date(),
  scope?: PeriodScope | null,
): QuerySpec {
  const f = effectiveFilters(globalFilters, widget.filters);
  const { from, to } = scopePeriod(resolvePeriod(f.period, now), scope);
  return {
    projectId,
    indicatorId: widget.indicatorId,
    groupBy: widget.groupBy,
    groupField: widget.groupBy === "field" ? widget.groupField : undefined,
    step: widget.groupBy === "time" ? (widget.step ?? "day") : undefined,
    compareDays: !widget.groupBy || widget.groupBy === "none" ? widget.options?.compareDays : undefined,
    from,
    to,
    adminUnitIds: f.adminUnitIds?.length ? f.adminUnitIds : undefined,
    siteIds: f.siteIds?.length ? f.siteIds : undefined,
    formId: f.formId || undefined,
    fields: f.fields?.length ? f.fields : undefined,
    validatedOnly: f.validatedOnly || undefined,
  };
}

/** Flat query-string parameters shared by the query, drill-down and export endpoints. */
export function specToParams(spec: QuerySpec): Record<string, string> {
  const p: Record<string, string> = { projectId: spec.projectId };
  const set = (k: string, v: string | undefined) => {
    if (v) p[k] = v;
  };
  set("indicatorId", spec.indicatorId);
  set("groupBy", spec.groupBy);
  set("groupField", spec.groupField);
  set("step", spec.step);
  set("compareDays", spec.compareDays ? String(spec.compareDays) : undefined);
  set("from", spec.from);
  set("to", spec.to);
  set("adminUnitIds", spec.adminUnitIds?.join(","));
  set("siteIds", spec.siteIds?.join(","));
  set("formId", spec.formId);
  if (spec.fields?.length) p.fields = JSON.stringify(spec.fields);
  if (spec.validatedOnly) p.validatedOnly = "true";
  return p;
}

/** Whether the widget is complete enough to query. */
export function isConfigured(widget: Pick<WidgetConfig, "type" | "indicatorId">): boolean {
  if (widget.type === "text" || widget.type === "map") return true;
  return Boolean(widget.indicatorId);
}
