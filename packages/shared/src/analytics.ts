import { z } from "zod";
import { thresholdRecipientSchema, type ThresholdRecipient } from "./notifications";
import { datasetStateSchema, DATASET_STATES, type DatasetState } from "./workflow";

/**
 * Analytics contract (indicators, aggregates, dashboards, map, thresholds, alerts).
 * Source of truth for the request schemas (zod) and the response types used by the web front-ends.
 * Indicators and thresholds are configuration, never code (SRS 1.3, R-AL-1, R-DB-1).
 */

// ---------------------------------------------------------------- vocabulary

export const GRAINS = ["day", "week", "month"] as const;
export type Grain = (typeof GRAINS)[number];
export const grainSchema = z.enum(GRAINS);

/** `country` is the national total; `site` rows are per monitoring site (R-GEO-2). */
export const UNIT_LEVELS = ["country", "region", "district", "commune", "site"] as const;
export type UnitLevel = (typeof UNIT_LEVELS)[number];
export const unitLevelSchema = z.enum(UNIT_LEVELS);

export const INDICATOR_KINDS = ["count", "sum", "ratio", "breakdown"] as const;
export type IndicatorKind = (typeof INDICATOR_KINDS)[number];

export const WIDGET_TYPES = ["kpi", "timeseries", "bar", "stacked_bar", "donut", "gauge", "table", "map", "text"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

/** Channel of an external (free-text) threshold recipient. Other channels reach users through the gateway (ADR-0021). */
export const NOTIFICATION_CHANNELS = ["email"] as const;
export type NotificationChannelName = (typeof NOTIFICATION_CHANNELS)[number];

export const SEVERITIES = ["warning", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const ALERT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** Category keys reserved by `breakdown` indicators. */
export const BASE_CATEGORY = "__base__";
export const MISSING_CATEGORY = "__missing__";

/** States counted as provisional (R-VW-1): everything that is neither validated nor published. */
export const FINAL_STATES: readonly DatasetState[] = ["validated", "published"];
export const DEFAULT_QUERY_STATES: readonly DatasetState[] = DATASET_STATES.filter((s) => s !== "rejected");
export const DEFAULT_MIN_CELL_SIZE = 5;

const uuid = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

export const localizedTextSchema = z.object({
  fr: z.string().trim().min(1).max(300),
  en: z.string().trim().min(1).max(300).optional(),
});
export type LocalizedText = z.infer<typeof localizedTextSchema>;

// ------------------------------------------------------------ field filters

const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_-]{0,63}(([./])[A-Za-z_][A-Za-z0-9_-]{0,63}){0,6}$/;
export const fieldPathSchema = z.string().regex(FIELD_PATH, "Invalid field path");
const scalarSchema = z.union([z.string().max(300), z.number().finite(), z.boolean()]);

export type Scalar = string | number | boolean;
export type FilterNode =
  | { op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; field: string; value: Scalar }
  | { op: "in" | "nin"; field: string; values: Scalar[] }
  | { op: "contains"; field: string; value: string | number }
  | { op: "exists" | "missing"; field: string }
  | { op: "between"; field: string; from: string | number; to: string | number }
  | { op: "and" | "or"; conditions: FilterNode[] }
  | { op: "not"; condition: FilterNode };

const MAX_FILTER_NODES = 50;
const MAX_FILTER_DEPTH = 5;

export function countFilterNodes(f: FilterNode, depth = 0): { nodes: number; depth: number } {
  if (f.op === "and" || f.op === "or") {
    return f.conditions.reduce(
      (acc, c) => {
        const r = countFilterNodes(c, depth + 1);
        return { nodes: acc.nodes + r.nodes, depth: Math.max(acc.depth, r.depth) };
      },
      { nodes: 1, depth },
    );
  }
  if (f.op === "not") {
    const r = countFilterNodes(f.condition, depth + 1);
    return { nodes: 1 + r.nodes, depth: r.depth };
  }
  return { nodes: 1, depth };
}

export const filterNodeSchema: z.ZodType<FilterNode> = z
  .lazy(() =>
    z.union([
      z.object({ op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]), field: fieldPathSchema, value: scalarSchema }).strict(),
      z.object({ op: z.enum(["in", "nin"]), field: fieldPathSchema, values: z.array(scalarSchema).min(1).max(100) }).strict(),
      z.object({ op: z.literal("contains"), field: fieldPathSchema, value: z.union([z.string().max(300), z.number().finite()]) }).strict(),
      z.object({ op: z.enum(["exists", "missing"]), field: fieldPathSchema }).strict(),
      z
        .object({
          op: z.literal("between"),
          field: fieldPathSchema,
          from: z.union([z.string().max(100), z.number().finite()]),
          to: z.union([z.string().max(100), z.number().finite()]),
        })
        .strict(),
      z.object({ op: z.enum(["and", "or"]), conditions: z.array(filterNodeSchema).min(1).max(MAX_FILTER_NODES) }).strict(),
      z.object({ op: z.literal("not"), condition: filterNodeSchema }).strict(),
    ]),
  )
  .superRefine((f, ctx) => {
    const { nodes, depth } = countFilterNodes(f);
    if (nodes > MAX_FILTER_NODES) ctx.addIssue({ code: "custom", message: `Filter has more than ${MAX_FILTER_NODES} conditions` });
    if (depth > MAX_FILTER_DEPTH) ctx.addIssue({ code: "custom", message: `Filter is nested deeper than ${MAX_FILTER_DEPTH} levels` });
  });

// ---------------------------------------------------------- indicator model

/**
 * `plus`: further numeric fields added to `field`, for a head count kept in several questions (men, women, boys and
 * girls of a group). A record counts as soon as one of the fields holds a number; an empty field adds nothing.
 */
export type MeasureSpec = { kind: "count"; filter?: FilterNode } | { kind: "sum"; field: string; plus?: string[]; filter?: FilterNode };
const plusSchema = z.array(fieldPathSchema).min(1).max(12).optional();
export const measureSchema: z.ZodType<MeasureSpec> = z.union([
  z.object({ kind: z.literal("count"), filter: filterNodeSchema.optional() }).strict(),
  z.object({ kind: z.literal("sum"), field: fieldPathSchema, plus: plusSchema, filter: filterNodeSchema.optional() }).strict(),
]);

export type IndicatorDefinition =
  | { kind: "count"; filter?: FilterNode }
  | { kind: "sum"; field: string; plus?: string[]; filter?: FilterNode }
  | { kind: "ratio"; numerator: MeasureSpec; denominator: MeasureSpec; scale?: number; filter?: FilterNode }
  /**
   * `weight`: numeric field each record counts for, instead of 1 (the head count of a group record), so that the
   * categories add up to people rather than to records. A record without a number there counts for 0.
   */
  | { kind: "breakdown"; field: string; multiple?: boolean; weight?: string; filter?: FilterNode };

export const indicatorDefinitionSchema: z.ZodType<IndicatorDefinition> = z.union([
  z.object({ kind: z.literal("count"), filter: filterNodeSchema.optional() }).strict(),
  z.object({ kind: z.literal("sum"), field: fieldPathSchema, plus: plusSchema, filter: filterNodeSchema.optional() }).strict(),
  z
    .object({
      kind: z.literal("ratio"),
      numerator: measureSchema,
      denominator: measureSchema,
      /** Multiplier applied to numerator / denominator (100 for a percentage). */
      scale: z.number().finite().positive().max(1_000_000).default(1),
      filter: filterNodeSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("breakdown"), field: fieldPathSchema, multiple: z.boolean().default(false), weight: fieldPathSchema.optional(), filter: filterNodeSchema.optional() }).strict(),
]);

function filterFields(f: FilterNode | undefined, out: Set<string>): void {
  if (!f) return;
  if ("conditions" in f) for (const c of f.conditions) filterFields(c, out);
  else if ("condition" in f) filterFields(f.condition, out);
  else out.add(f.field);
}

/**
 * Record fields an indicator reads: the measured or broken-down field and every field of its filters (numerator and
 * denominator included). A plain count without a filter reads no field: it counts every record. Sorted, without repeats.
 */
export function indicatorFields(def: IndicatorDefinition): string[] {
  const out = new Set<string>();
  const measure = (m: MeasureSpec) => {
    if (m.kind === "sum") out.add(m.field);
    filterFields(m.filter, out);
  };
  if (def.kind === "sum" || def.kind === "breakdown") out.add(def.field);
  if (def.kind === "ratio") {
    measure(def.numerator);
    measure(def.denominator);
  }
  filterFields(def.filter, out);
  return [...out].sort();
}

export const classificationSchema = z
  .object({
    method: z.enum(["quantile", "equal", "manual"]).default("quantile"),
    /** 2 to 6 classes (the IOM ramp has six steps, 01-dashboard.md 5.1). */
    classes: z.number().int().min(2).max(6).default(6),
    /** Upper bounds of the classes but the last, ascending. Required when method is "manual". */
    breaks: z.array(z.number().finite()).max(5).optional(),
    palette: z.string().max(40).optional(),
  })
  .refine((c) => c.method !== "manual" || (c.breaks && c.breaks.length === c.classes - 1), {
    message: "Manual classification needs classes - 1 ascending breaks",
  })
  .refine((c) => !c.breaks || c.breaks.every((b, i, a) => i === 0 || (a[i - 1] as number) < b), { message: "Breaks must be strictly ascending" });
export type Classification = z.infer<typeof classificationSchema>;

export const indicatorDisplaySchema = z.object({
  decimals: z.number().int().min(0).max(6).default(0),
  /** Part of the default dashboard as a key figure, in this order. */
  kpi: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(1000).default(100),
  /** Which direction is unfavourable; drives delta colouring and alert wording. */
  direction: z.enum(["higher_is_worse", "higher_is_better", "neutral"]).default("neutral"),
  /** Indicator can be selected as a map layer (R-MP-7). */
  mapLayer: z.boolean().default(false),
  theme: z.string().trim().max(60).optional(),
});

export const indicatorCodeSchema = z.string().trim().regex(/^[a-z][a-z0-9_]{1,62}$/, "Lowercase letters, digits and underscores");

const indicatorShape = {
  name: localizedTextSchema,
  description: localizedTextSchema.optional(),
  /** Unit label, e.g. { fr: "voyageurs" }. */
  unit: localizedTextSchema.optional(),
  /** Restrict to one form; null = every form of the project. */
  formKey: z.string().trim().min(1).max(120).nullable(),
  definition: indicatorDefinitionSchema,
  classification: classificationSchema,
  display: indicatorDisplaySchema,
  /** Form fields a record-level drill-down may show (R-DB-5, R-NF-13). Empty: metadata only. */
  drilldownFields: z.array(fieldPathSchema).max(20),
};

export const createIndicatorSchema = z.object({
  projectId: uuid,
  code: indicatorCodeSchema,
  ...indicatorShape,
  formKey: indicatorShape.formKey.default(null),
  classification: classificationSchema.default({ method: "quantile", classes: 6 }),
  display: indicatorDisplaySchema.default(indicatorDisplaySchema.parse({})),
  drilldownFields: indicatorShape.drilldownFields.default([]),
});
export type CreateIndicatorInput = z.infer<typeof createIndicatorSchema>;

/**
 * Application of an indicator pack to a project. `forms` names the form (by id) playing each role of the pack; a role
 * left out is recognised from the questionnaire when exactly one form of the project matches.
 */
export const applyIndicatorPackSchema = z.object({
  projectId: uuid,
  pack: z.string().trim().regex(/^[a-z][a-z0-9-]{1,40}$/, "Unknown pack"),
  forms: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,20}$/), uuid).default({}),
});
export type ApplyIndicatorPackInput = z.infer<typeof applyIndicatorPackSchema>;

/** No defaults here: a PATCH must never overwrite a stored value that the caller did not send. */
export const updateIndicatorSchema = z
  .object({ ...indicatorShape, status: z.enum(["active", "archived"]) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });
export type UpdateIndicatorInput = z.infer<typeof updateIndicatorSchema>;

export interface IndicatorView {
  id: string;
  projectId: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText | null;
  unit: LocalizedText | null;
  formKey: string | null;
  definition: IndicatorDefinition;
  kind: IndicatorKind;
  classification: Classification;
  display: z.infer<typeof indicatorDisplaySchema>;
  drilldownFields: string[];
  status: "active" | "archived";
  version: number;
  /** True while a definition change waits for the worker to rebuild the aggregates. */
  rebuildPending: boolean;
  computedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ------------------------------------------------------------ query filters

export const statesParamSchema = z
  .union([z.string(), z.array(datasetStateSchema)])
  .transform((v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : v))
  .pipe(z.array(datasetStateSchema).min(1).max(DATASET_STATES.length));

/** Filters shared by global dashboard filters, widget-local filters and every read endpoint (R-DB-3, R-DB-4). */
export const widgetFiltersSchema = z.object({
  period: z
    .object({
      from: isoDate.optional(),
      to: isoDate.optional(),
      /** Relative period ending on `to` (default: today). */
      lastDays: z.number().int().min(1).max(3660).optional(),
    })
    .optional(),
  unitLevel: unitLevelSchema.optional(),
  unitId: uuid.optional(),
  siteId: uuid.optional(),
  formKey: z.string().trim().min(1).max(120).optional(),
  states: statesParamSchema.optional(),
  /** Arbitrary form-field filter. Served from observations (cached), not from pre-aggregates. */
  fields: filterNodeSchema.optional(),
});
export type WidgetFilters = z.infer<typeof widgetFiltersSchema>;

const jsonParam = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Expected JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);

/** Query string form of the filters, used by every GET read endpoint. */
export const filterQuerySchema = z.object({
  projectId: uuid,
  from: isoDate.optional(),
  to: isoDate.optional(),
  lastDays: z.coerce.number().int().min(1).max(3660).optional(),
  grain: grainSchema.default("day"),
  unitLevel: unitLevelSchema.optional(),
  unitId: uuid.optional(),
  siteId: uuid.optional(),
  formKey: z.string().trim().min(1).max(120).optional(),
  states: statesParamSchema.optional(),
  validatedOnly: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  fields: jsonParam(filterNodeSchema).optional(),
});
export type FilterQuery = z.infer<typeof filterQuerySchema>;

// ------------------------------------------------------------ response types

export interface AnalyticsMeta {
  /** When the pre-aggregates behind the response were last computed (R-DB-6); null when never. */
  asOf: string | null;
  /** Share of provisional records (not validated or published) among the records included, 0..1 (R-DB-6). */
  provisionalShare: number;
  /** Records per data state included in the response (R-MP-5). */
  stateBreakdown: Partial<Record<DatasetState, number>>;
  nRecords: number;
  source: "aggregates" | "observations";
  indicator: { id: string; code: string; name: LocalizedText; unit: LocalizedText | null; kind: IndicatorKind; decimals: number; direction: string } | null;
  period: { from: string | null; to: string | null; grain: Grain };
  states: DatasetState[];
}

export interface Enveloped<T> {
  data: T;
  meta: AnalyticsMeta;
}

export interface SeriesPoint {
  /** Period start, YYYY-MM-DD. */
  t: string;
  value: number | null;
  nRecords: number;
  provisionalShare: number;
}
export interface SeriesResult {
  indicatorId: string;
  code: string;
  name: LocalizedText;
  unit: LocalizedText | null;
  points: SeriesPoint[];
}

export interface KpiResult {
  indicatorId: string;
  code: string;
  value: number | null;
  nRecords: number;
  suppressed: boolean;
  delta: { windowDays: number; previous: number | null; changePct: number | null } | null;
}

export interface ChoroplethItem {
  unitId: string;
  unitCode: string | null;
  name: string;
  level: UnitLevel;
  value: number | null;
  /** 0-based class index into legend.breaks, null when there is no data. */
  class: number | null;
  nRecords: number;
  provisionalShare: number;
  /** All records of the unit are provisional (dotted outline in the design). */
  allProvisional: boolean;
  thresholdBreached: boolean;
  alertCount: number;
  criticalAlertCount: number;
}
export interface MapLegend {
  method: "quantile" | "equal" | "manual";
  /** Upper bounds of every class but the last; class i covers (breaks[i-1], breaks[i]]. */
  breaks: number[];
  min: number | null;
  max: number | null;
  classes: number;
  unit: LocalizedText | null;
  palette: string | null;
}
export interface SymbolItem {
  siteId: string;
  siteCode: string | null;
  name: string;
  lon: number | null;
  lat: number | null;
  adminUnitId: string | null;
  value: number | null;
  nRecords: number;
  provisionalShare: number;
  alertCount: number;
  criticalAlertCount: number;
}

export interface PanelResult {
  scope: { level: UnitLevel; id: string | null; name: string; code: string | null; parentName: string | null };
  indicator: { id: string; code: string; name: LocalizedText; unit: LocalizedText | null };
  value: number | null;
  suppressed: boolean;
  trend: SeriesPoint[];
  /** Latest daily observations of the aggregate, newest first (R-MP-5). Never individual records. */
  latest: { t: string; value: number | null; nRecords: number }[];
  nRecords: number;
  stateBreakdown: Partial<Record<DatasetState, number>>;
  lastUpdate: string | null;
  openAlerts: AlertView[];
  /** Per-site (when the scope is a unit) values for the bars of the panel. */
  bySite: { siteId: string; name: string; value: number | null }[];
}

export interface BreakdownItem {
  key: string;
  label: string;
  count: number | null;
  /** count / base, 0..1. */
  share: number | null;
  /** Integer percentage, largest remainder method for single choice questions (design 02 §3). */
  sharePct: number | null;
}
export interface BreakdownResult {
  /** Records that answered (denominator of every share). */
  base: number | null;
  /** Records without an answer; reported apart from the categories. */
  missing: number | null;
  multiple: boolean;
  suppressed: boolean;
  lowSample: boolean;
  items: BreakdownItem[];
}

// ------------------------------------------------------------- dashboards

export const widgetConfigSchema = z
  .object({
    grain: grainSchema.optional(),
    groupBy: z.enum(["period", "unit", "site", "category", "none"]).optional(),
    unitLevel: unitLevelSchema.optional(),
    /** KPI: compare with the previous window of this many days. */
    compareDays: z.number().int().min(1).max(366).optional(),
    gauge: z.object({ min: z.number().default(0), max: z.number() }).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    order: z.enum(["value_desc", "value_asc", "label"]).optional(),
    /** Free text widget content. */
    text: localizedTextSchema.optional(),
    /** Map widget: the layer is one of the indicators of the project. */
    cumulative: z.boolean().optional(),
  })
  .strict();
export type WidgetConfig = z.infer<typeof widgetConfigSchema>;

export const widgetInputSchema = z
  .object({
    id: uuid.optional(),
    type: z.enum(WIDGET_TYPES),
    title: localizedTextSchema.optional(),
    /** Primary indicator; `indicatorIds` adds series for time series and tables. */
    indicatorId: uuid.nullable().default(null),
    indicatorIds: z.array(uuid).max(8).default([]),
    config: widgetConfigSchema.default({}),
    filters: widgetFiltersSchema.default({}),
    position: z.object({ x: z.number().int().min(0).max(63), y: z.number().int().min(0).max(1000), w: z.number().int().min(1).max(12), h: z.number().int().min(1).max(24) }).default({ x: 0, y: 0, w: 4, h: 3 }),
  })
  .refine((w) => w.type === "text" || w.indicatorId !== null, { message: "indicatorId is required unless the widget is free text", path: ["indicatorId"] });
export type WidgetInput = z.infer<typeof widgetInputSchema>;

// ------------------------------------------- dashboards as stored for the front-end

const feDay = isoDate;
export const feFilterSetSchema = z
  .object({
    period: z
      .union([
        z.object({ kind: z.literal("preset"), preset: z.enum(["last7", "last30", "last90", "last365", "all"]) }).strict(),
        z.object({ kind: z.literal("range"), from: feDay.optional(), to: feDay.optional() }).strict(),
      ])
      .optional(),
    adminUnitIds: z.array(z.string().max(100)).max(200).optional(),
    siteIds: z.array(z.string().max(100)).max(200).optional(),
    formId: z.string().max(200).optional(),
    fields: z.array(z.object({ field: fieldPathSchema, op: z.enum(["eq", "neq", "in"]), values: z.array(z.string().max(300)).max(100) }).strict()).max(20).optional(),
    validatedOnly: z.boolean().optional(),
  })
  .strict();
export type FeFilterSet = z.infer<typeof feFilterSetSchema>;

export const FE_WIDGET_TYPES = ["keyFigure", "timeSeries", "bar", "stackedBar", "donut", "gauge", "table", "text", "map"] as const;
export type FeWidgetType = (typeof FE_WIDGET_TYPES)[number];

export const feWidgetSchema = z
  .object({
    id: z.string().max(100).optional(),
    type: z.enum(FE_WIDGET_TYPES),
    title: z.string().max(200),
    layout: z.object({ w: z.union([z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12)]), h: z.union([z.literal(1), z.literal(2), z.literal(3)]) }).strict(),
    indicatorId: z.string().max(100).optional(),
    groupBy: z.enum(["none", "time", "site", "adminUnit", "field"]).optional(),
    groupField: z.string().max(200).optional(),
    step: grainSchema.optional(),
    filters: feFilterSetSchema.default({}),
    options: z
      .object({
        text: z.string().max(5000).optional(),
        gaugeMin: z.number().finite().optional(),
        gaugeMax: z.number().finite().optional(),
        favourable: z.enum(["up", "down"]).optional(),
        mapLayer: z.string().max(100).optional(),
        horizontal: z.boolean().optional(),
        /** Key figure: also compare the last N days with the N days before (sent to /query as `compareDays`). */
        compareDays: z.number().int().min(1).max(366).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();
export type FeWidget = z.infer<typeof feWidgetSchema>;

export const dashboardDraftSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).optional(),
    visibility: z.enum(["private", "project"]).default("private"),
    filters: feFilterSetSchema.default({}),
    widgets: z.array(feWidgetSchema).max(60).default([]),
  })
  .strict();
export type DashboardDraftInput = z.infer<typeof dashboardDraftSchema>;
export const createDashboardSchema = dashboardDraftSchema.extend({ projectId: uuid });
export type CreateDashboardInput = z.infer<typeof createDashboardSchema>;

export interface DashboardConfigView {
  id: string;
  projectId: string;
  name: string;
  description?: string;
  visibility: "private" | "project";
  isDefault: boolean;
  ownerId: string | null;
  ownerName?: string;
  updatedAt: string;
  filters: FeFilterSet;
  widgets: (FeWidget & { id: string })[];
}
export type DashboardSummaryView = Omit<DashboardConfigView, "widgets" | "filters" | "description">;

/** Body of POST /widgets/query: evaluates one widget without saving it. */
export const widgetQuerySchema = z.object({
  projectId: uuid,
  widget: widgetInputSchema,
  globalFilters: widgetFiltersSchema.default({}),
});
export type WidgetQueryInput = z.infer<typeof widgetQuerySchema>;

export const dataQuerySchema = z.object({
  /** Overrides the saved global filters of the dashboard for this call. */
  filters: widgetFiltersSchema.optional(),
});

// ------------------------------------------------------- drill-down / export

export const drilldownQuerySchema = filterQuerySchema.extend({
  indicatorId: uuid,
  /** `aggregate`: daily aggregate rows (default). `records`: observation rows, restricted and audited (R-NF-13). */
  mode: z.enum(["aggregate", "records"]).default("aggregate"),
  category: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type DrilldownQuery = z.infer<typeof drilldownQuerySchema>;

export const exportQuerySchema = z.object({
  format: z.enum(["csv", "xlsx"]).default("csv"),
  /** `widget` exports what the widget displays; `records` the underlying rows (same rules as drill-down). */
  content: z.enum(["widget", "aggregate", "records"]).default("widget"),
});

// ------------------------------------------------------ thresholds / alerts

const thresholdRuleSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("absolute"),
    operator: z.enum(["gt", "gte"]).default("gt"),
    value: z.number().finite(),
    /** The indicator is summed over this many days ending today. */
    windowDays: z.number().int().min(1).max(90).default(1),
  }),
  z.object({
    type: z.literal("relative"),
    /** Breach when the last `days` days exceed the preceding `days` days by more than this percentage (R-AL-2). */
    percent: z.number().finite().positive().max(100_000),
    days: z.number().int().min(1).max(90),
    /** Ignore the signal while the current window is below this value (noise guard). */
    minCurrent: z.number().finite().min(0).default(1),
    /** Zero baseline: percent is undefined; breach when the current value reaches this value. null = never. */
    zeroBaselineValue: z.number().finite().min(0).nullable().default(null),
  }),
]);
export type ThresholdRule = z.infer<typeof thresholdRuleSchema>;

/**
 * Threshold recipient: a platform user `{ kind: "user", userId }`, every member of the project holding a role
 * `{ kind: "role", role }`, or an external e-mail address (historical shape `{ channel: "email", address }`, stored
 * unchanged). Users follow their own channel preferences (notification gateway, ADR-0021).
 */
export const recipientSchema = thresholdRecipientSchema;
export type Recipient = ThresholdRecipient;

const thresholdShape = {
  name: z.string().trim().min(1).max(200),
  indicatorId: uuid,
  rule: thresholdRuleSchema,
  /** Level at which the rule is evaluated: every unit of this level, or every site (R-AL-3). */
  targetLevel: unitLevelSchema,
  /** Restrict to these units/sites; null evaluates all of them. */
  targetIds: z.array(uuid).max(500).nullable(),
  /** Per-target replacement of the numeric parameter (absolute `value` or relative `percent`). */
  overrides: z.array(z.object({ targetId: uuid, value: z.number().finite().optional(), percent: z.number().finite().positive().optional() })).max(500),
  severity: z.enum(SEVERITIES),
  /** Minimum interval between two notifications for the same condition (R-AL-8). */
  minRepeatMinutes: z.number().int().min(0).max(60 * 24 * 30),
  recipients: z.array(recipientSchema).max(50),
  /** Data states counted by the rule. */
  states: z.array(datasetStateSchema).min(1),
  enabled: z.boolean(),
};

export const createThresholdSchema = z.object({
  projectId: uuid,
  ...thresholdShape,
  targetIds: thresholdShape.targetIds.default(null),
  overrides: thresholdShape.overrides.default([]),
  severity: thresholdShape.severity.default("warning"),
  minRepeatMinutes: thresholdShape.minRepeatMinutes.default(1440),
  recipients: thresholdShape.recipients.default([]),
  states: thresholdShape.states.default([...DEFAULT_QUERY_STATES]),
  enabled: thresholdShape.enabled.default(true),
});
export type CreateThresholdInput = z.infer<typeof createThresholdSchema>;
/** No defaults: a PATCH must never overwrite a stored value that the caller did not send. */
export const updateThresholdSchema = z
  .object(thresholdShape)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });
export type UpdateThresholdInput = z.infer<typeof updateThresholdSchema>;

export interface ThresholdView {
  id: string;
  projectId: string;
  name: string;
  indicatorId: string;
  indicatorCode: string;
  rule: ThresholdRule;
  targetLevel: UnitLevel;
  targetIds: string[] | null;
  overrides: { targetId: string; value?: number; percent?: number }[];
  severity: Severity;
  minRepeatMinutes: number;
  recipients: Recipient[];
  states: DatasetState[];
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const alertsQuerySchema = z.object({
  projectId: uuid,
  /** `active` = open or acknowledged. */
  status: z.enum(["open", "acknowledged", "resolved", "active", "all"]).default("active"),
  severity: z.enum(SEVERITIES).optional(),
  indicatorId: uuid.optional(),
  thresholdId: uuid.optional(),
  unitId: uuid.optional(),
  siteId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type AlertsQuery = z.infer<typeof alertsQuerySchema>;

export const acknowledgeSchema = z.object({ note: z.string().trim().max(1000).optional() });

/** `escalated`: unacknowledged critical alert escalated to the project managers (notification gateway, 0077). */
export type AlertEventType = "raised" | "repeated" | "notified" | "notification_suppressed" | "acknowledged" | "resolved" | "reopened" | "escalated";

export interface AlertView {
  id: string;
  projectId: string;
  thresholdId: string;
  thresholdName: string;
  indicatorId: string;
  indicatorCode: string;
  severity: Severity;
  status: AlertStatus;
  unitLevel: UnitLevel;
  unitId: string | null;
  siteId: string | null;
  targetName: string | null;
  value: number | null;
  baseline: number | null;
  changePct: number | null;
  ruleType: "absolute" | "relative";
  windowStart: string;
  windowEnd: string;
  raisedAt: string;
  lastEvaluatedAt: string;
  lastNotifiedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: { id: string; name: string | null; email: string | null } | null;
  acknowledgeNote: string | null;
  resolvedAt: string | null;
}
export interface AlertEventView {
  id: number;
  type: AlertEventType;
  at: string;
  actor: { id: string; name: string | null; email: string | null } | null;
  data: Record<string, unknown>;
}

/** Audit actions written by the analytics module. */
export const ANALYTICS_AUDIT_ACTIONS = [
  "indicator.create",
  "indicator.update",
  "indicator.archive",
  "threshold.create",
  "threshold.update",
  "threshold.delete",
  "alert.acknowledge",
  "dashboard.create",
  "dashboard.update",
  "dashboard.delete",
  "analytics.export",
  "analytics.drilldown_records",
] as const;
