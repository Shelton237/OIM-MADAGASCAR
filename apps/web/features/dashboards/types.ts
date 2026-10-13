/**
 * Domain types of the dashboards feature. They follow the endpoint proposals of docs/design/01..03 until
 * docs/api/analytics.md is published; every network call goes through api/endpoints.ts so a contract change
 * stays in one place.
 */

/** A label stored in the database: either a plain string or one string per language (KoBo translations). */
export type Localized = string | Readonly<Record<string, string>>;

export const WIDGET_TYPES = [
  "keyFigure",
  "timeSeries",
  "bar",
  "stackedBar",
  "donut",
  "gauge",
  "table",
  "text",
  "map",
] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

/** Widget types that read an indicator from the analytics API (free text and map do not). */
export const DATA_WIDGET_TYPES: readonly WidgetType[] = [
  "keyFigure",
  "timeSeries",
  "bar",
  "stackedBar",
  "donut",
  "gauge",
  "table",
];

export type PeriodPreset = "last7" | "last30" | "last90" | "last365" | "all";

export type PeriodFilter =
  | { kind: "preset"; preset: PeriodPreset }
  | { kind: "range"; from?: string; to?: string };

export type FieldOperator = "eq" | "neq" | "in";

/** Filter on an arbitrary form field (R-DB-3). `field` is the field key of the form schema. */
export interface FieldFilter {
  field: string;
  op: FieldOperator;
  /** One value for eq/neq, several for in. Values are choice keys or typed literals. */
  values: string[];
}

/**
 * Filters of a dashboard (global) or of a widget (override). A key that is `undefined` means "not set":
 * on a widget it is inherited from the dashboard (R-DB-4).
 */
export interface FilterSet {
  period?: PeriodFilter;
  adminUnitIds?: string[];
  siteIds?: string[];
  formId?: string;
  fields?: FieldFilter[];
  /** Restrict to validated and published records (R-VW-1 toggle). */
  validatedOnly?: boolean;
}

export const FILTER_KEYS = ["period", "adminUnitIds", "siteIds", "formId", "fields", "validatedOnly"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export type GroupBy = "none" | "time" | "site" | "adminUnit" | "field";
export type TimeStep = "day" | "week" | "month";

export interface WidgetLayout {
  /** Columns out of 12 on a wide screen. */
  w: 3 | 4 | 6 | 8 | 12;
  /** Height class: 1 compact (key figure), 2 standard chart, 3 tall. */
  h: 1 | 2 | 3;
}

export interface WidgetOptions {
  /** Free text widget content (plain text, never HTML). */
  text?: string;
  gaugeMin?: number;
  gaugeMax?: number;
  /** Delta direction for key figures: "up" means an increase is favourable; unset = neutral (00 section 5.8). */
  favourable?: "up" | "down";
  /** Map widget: layer / indicator code handed to the map slot. */
  mapLayer?: string;
  /** Horizontal bars instead of vertical. */
  horizontal?: boolean;
  /** Key figure: also compare the last N days with the N days before (sent to /query as `compareDays`). */
  compareDays?: number;
}

export interface WidgetConfig {
  id: string;
  type: WidgetType;
  title: string;
  layout: WidgetLayout;
  indicatorId?: string;
  groupBy?: GroupBy;
  /** Form field used when groupBy is "field". */
  groupField?: string;
  step?: TimeStep;
  /** Widget-level filters; each defined key overrides the dashboard filter of the same name. */
  filters: FilterSet;
  options: WidgetOptions;
}

export type Visibility = "private" | "project";

export interface DashboardConfig {
  id: string;
  projectId: string;
  name: string;
  description?: string;
  visibility: Visibility;
  isDefault: boolean;
  ownerId: string;
  ownerName?: string;
  updatedAt: string;
  filters: FilterSet;
  widgets: WidgetConfig[];
}

export type DashboardSummary = Pick<
  DashboardConfig,
  "id" | "projectId" | "name" | "visibility" | "isDefault" | "ownerId" | "ownerName" | "updatedAt"
>;

/** Draft sent when creating or replacing a dashboard. */
export type DashboardDraft = Pick<DashboardConfig, "name" | "description" | "visibility" | "filters" | "widgets">;

export interface Indicator {
  id: string;
  code: string;
  label: Localized;
  /** Name in every language (GET /indicators); `label` is already picked for the request language. */
  nameI18n?: Localized | null;
  unit?: string | null;
  /** Dimensions the indicator can be broken down by; the builder only offers these. */
  dimensions?: GroupBy[];
}

export interface Site {
  id: string;
  shortName: string;
  name: Localized;
  type?: string;
  adminUnitCode?: string;
  status?: string;
}

export interface AdminUnit {
  id: string;
  code: string;
  name: Localized;
  level: "region" | "district" | "commune";
  parentId?: string | null;
}

export interface FormSummary {
  id: string;
  name: Localized;
  version?: string;
}

export type FieldType = "select_one" | "select_multiple" | "yesno" | "integer" | "decimal" | "text" | "date";

export interface FormField {
  key: string;
  label: Localized;
  type: FieldType;
  choices?: { key: string; label: Localized }[];
  /** First form version containing the field (R-KB-4). */
  sinceVersion?: string;
}

// ---------------------------------------------------------------------------------------------------------
// Query results

export interface SeriesPoint {
  /** ISO date for time breakdowns, otherwise a category key. */
  x: string;
  label?: Localized;
  y: number | null;
  /** The server hides counts under the minimum cell size (R-NF-13). */
  suppressed?: boolean;
}

export interface Series {
  key: string;
  label: Localized;
  points: SeriesPoint[];
}

export interface TableColumn {
  key: string;
  label: Localized;
  numeric?: boolean;
}

export type TableRow = Record<string, string | number | null>;

export interface QueryResult {
  /** Time the figures were computed (R-DB-6). */
  asOf: string;
  /** Share of provisional records included, 0 to 1 (R-DB-6). */
  provisionalShare: number;
  stateBreakdown?: Record<string, number>;
  unit?: string | null;
  recordCount?: number;
  /** Number of respondents or records the figures rest on. */
  base?: number;
  minCount?: number;
  value?: number | null;
  previousValue?: number | null;
  deltaPct?: number | null;
  suppressed?: boolean;
  series?: Series[];
  columns?: TableColumn[];
  rows?: TableRow[];
}

/** Resolved parameters of one analytics query: what the API receives and what exports and drill-down reuse. */
export interface QuerySpec {
  projectId: string;
  indicatorId?: string;
  groupBy?: GroupBy;
  groupField?: string;
  step?: TimeStep;
  /** Key figures: delta between the last N days and the N days before. */
  compareDays?: number;
  from?: string;
  to?: string;
  adminUnitIds?: string[];
  siteIds?: string[];
  formId?: string;
  fields?: FieldFilter[];
  validatedOnly?: boolean;
}

export interface RecordsPage {
  columns: TableColumn[];
  rows: TableRow[];
  total: number;
  asOf?: string;
  /** True when rows describe single respondents; needs an explicit permission (R-NF-13). */
  individualLevel?: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Monitoring points (02) and survey (03)

export interface SiteSummary {
  zone?: Localized;
  activeSites: number;
  enumeratorCount?: number;
  supervisorCount?: number;
}

export interface SiteKpis {
  asOf: string;
  provisionalShare: number;
  dailyAverageObserved: number | null;
  entriesTotal: number | null;
  exitsTotal: number | null;
  entriesShare: number | null;
}

export interface SiteMeta {
  description?: Localized;
  forms: { name: Localized; version?: string }[];
  collectionSchedule?: Localized;
  lastSubmissionAt?: string | null;
  /** Hours without a submission after which the line turns to a warning. */
  silentAfterHours?: number;
  unresolvedLabelCount: number;
}

export interface ShareRow {
  key: string;
  label: Localized;
  count: number | null;
  /** Share 0..100, computed on the server by the largest remainder method. */
  share: number | null;
  suppressed?: boolean;
}

export interface ShareTable {
  asOf: string;
  provisionalShare: number;
  base: number;
  minCount?: number;
  rows: ShareRow[];
}

export interface SiteProfile {
  asOf: string;
  provisionalShare: number;
  base: number;
  minCount?: number;
  directionShare: { entries: number; exits: number } | null;
  sexShare?: { female: number; male: number; base: number } | null;
  femaleShareByAgeBand: { key: string; label: Localized; female: number; male: number; base: number }[];
  transportModes: ShareRow[];
}

export type QuestionType = "single" | "multiple" | "yesno";

export interface SurveyQuestion {
  questionKey: string;
  label: Localized;
  type: QuestionType;
  /** Respondents who answered this question. */
  base: number;
  /** Only for yesno. */
  yesShare?: number | null;
  /** Only for single and multiple. */
  choices?: { choiceKey: string; label: Localized; count: number | null; share: number | null; suppressed?: boolean }[];
  sinceVersion?: string;
  /** Configured meaning of a high "yes" share; unset means neutral colour (03 section 6). */
  favourable?: "up" | "down";
  suppressed?: boolean;
  asOf: string;
  provisionalShare: number;
}

export interface SurveyForm {
  formId: string;
  name: Localized;
}

export interface SurveySummary {
  form: { name: Localized };
  /** Optional second part of the sub-title (for instance the approach of the survey). */
  description?: Localized;
  respondentCount: number;
  asOf: string;
  provisionalShare: number;
  minCount?: number;
}
