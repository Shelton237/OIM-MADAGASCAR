import { buildUrl, fetchJson } from "./http";
import { specToParams } from "../lib/filters";
import type {
  AdminUnit,
  DashboardConfig,
  DashboardDraft,
  DashboardSummary,
  FieldType,
  FormField,
  FormSummary,
  Indicator,
  Localized,
  QueryResult,
  QuerySpec,
  RecordsPage,
  Series,
  ShareTable,
  Site,
  SiteKpis,
  SiteMeta,
  SiteProfile,
  SiteSummary,
  SurveyForm,
  SurveyQuestion,
  SurveySummary,
} from "../types";

/**
 * Every route the feature calls. Paths follow the proposals of docs/design/01 to 03 and the conventions of
 * docs/api/users.md; when docs/api/analytics.md or ingestion.md differ, only this file changes.
 */
export const ROUTES = {
  indicators: "/api/analytics/indicators",
  query: "/api/analytics/query",
  records: "/api/analytics/records",
  export: "/api/analytics/export",
  dashboards: "/api/analytics/dashboards",
  sites: "/api/analytics/sites",
  adminUnits: "/api/ingestion/units",
  forms: "/api/ingestion/forms",
  surveyForms: "/api/analytics/survey",
} as const;

// -- metadata used by filters and the widget editor --------------------------------------------------------

export const fetchIndicators = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: Indicator[] }>(ROUTES.indicators, { query: { projectId }, signal }).then((r) => r.items);

export const fetchSites = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: Site[] }>(ROUTES.sites, { query: { projectId }, signal }).then((r) => r.items);

/** Unit as served by GET /api/ingestion/units (docs/api/ingestion.md). */
interface RawUnit {
  id: string;
  level: AdminUnit["level"];
  parentId: string | null;
  name: string;
  nationalCode?: string | null;
  iomCode?: string | null;
  status?: string;
}

/** Shape adapter: the filters want a code (national code first, as in the analytics API) and a localized name. */
export function toAdminUnit(u: RawUnit): AdminUnit {
  return { id: u.id, code: u.nationalCode ?? u.iomCode ?? u.id, name: u.name, level: u.level, parentId: u.parentId ?? null };
}

export const fetchAdminUnits = (_projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: RawUnit[] }>(ROUTES.adminUnits, { query: { status: "active", limit: 500 }, signal }).then((r) =>
    r.items.map(toAdminUnit),
  );

/** Form as served by GET /api/ingestion/forms: the analytics filters name a form by its asset uid. */
interface RawForm {
  id: string;
  assetUid: string;
  name: string;
  versions?: { number: number }[];
}

export const toFormSummary = (f: RawForm): FormSummary => ({
  id: f.assetUid,
  name: f.name,
  version: f.versions?.[0] ? `v${f.versions[0].number}` : undefined,
});

export const fetchForms = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: RawForm[] }>(ROUTES.forms, { query: { projectId, mapped: true }, signal }).then((r) => r.items.map(toFormSummary));

interface RawField {
  path: string;
  name: string;
  kind: "question" | "group" | "repeat";
  type: string;
  dataType?: string;
  label?: Record<string, string> | string | null;
  choiceList?: string | null;
}
interface RawChoice {
  listName: string;
  name: string;
  label?: Record<string, string> | string | null;
}

const lab = (l: RawField["label"], fallback: string): Localized => (l && (typeof l === "string" || Object.keys(l).length > 0) ? l : fallback);

function fieldType(f: RawField, choices: RawChoice[]): FieldType {
  const t = `${f.type} ${f.dataType ?? ""}`.toLowerCase();
  if (t.includes("select_multiple")) return "select_multiple";
  if (t.includes("select_one")) {
    const names = choices.filter((c) => c.listName === f.choiceList).map((c) => c.name.toLowerCase());
    const yn = names.length === 2 && (["yes", "no"].every((n) => names.includes(n)) || ["oui", "non"].every((n) => names.includes(n)));
    return yn ? "yesno" : "select_one";
  }
  if (t.includes("decimal") || t.includes("float") || t.includes("double")) return "decimal";
  if (t.includes("integer") || t.includes("int")) return "integer";
  if (t.includes("date")) return "date";
  return "text";
}

/** Shape adapter of GET /forms/:id/schema (questions only, choices attached to their list). */
export function toFormFields(schema: { fields: RawField[]; choices?: RawChoice[] }): FormField[] {
  const choices = schema.choices ?? [];
  return schema.fields
    .filter((f) => f.kind === "question")
    .map((f) => {
      const type = fieldType(f, choices);
      const list = choices.filter((c) => c.listName === f.choiceList);
      return {
        key: f.path,
        label: lab(f.label, f.name),
        type,
        ...(type === "select_one" || type === "select_multiple" || type === "yesno"
          ? { choices: list.map((c) => ({ key: c.name, label: lab(c.label, c.name) })) }
          : {}),
      };
    });
}

/** Fields of a form come from the dynamic schema of the ingestion module (R-KB-2); nothing is hard-coded. */
export async function fetchFormFields(assetUid: string, signal?: AbortSignal): Promise<FormField[]> {
  const list = await fetchJson<{ items: RawForm[] }>(ROUTES.forms, { query: { q: assetUid }, signal });
  const form = list.items.find((f) => f.assetUid === assetUid);
  if (!form) return [];
  const schema = await fetchJson<{ fields: RawField[]; choices?: RawChoice[] }>(`${ROUTES.forms}/${encodeURIComponent(form.id)}/schema`, { signal });
  return toFormFields(schema);
}

// -- widget data, drill-down, export -----------------------------------------------------------------------

export const queryWidget = (spec: QuerySpec, signal?: AbortSignal) =>
  fetchJson<QueryResult>(ROUTES.query, { query: specToParams(spec), signal });

export const fetchRecords = (spec: QuerySpec, limit: number, offset: number, signal?: AbortSignal) =>
  fetchJson<RecordsPage>(ROUTES.records, { query: { ...specToParams(spec), limit, offset }, signal });

export type ExportFormat = "csv" | "xlsx";

/** Download link for the records behind a widget (R-DB-5). The server enforces `export:run` and the state rules. */
export function exportUrl(spec: QuerySpec, format: ExportFormat): string {
  return buildUrl(ROUTES.export, { ...specToParams(spec), format });
}

// -- dashboards --------------------------------------------------------------------------------------------

export const fetchDashboards = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: DashboardSummary[] }>(ROUTES.dashboards, { query: { projectId }, signal }).then((r) => r.items);

export const fetchDashboard = (id: string, signal?: AbortSignal) =>
  fetchJson<DashboardConfig>(`${ROUTES.dashboards}/${encodeURIComponent(id)}`, { signal });

export const createDashboard = (projectId: string, draft: DashboardDraft) =>
  fetchJson<DashboardConfig>(ROUTES.dashboards, { method: "POST", body: { projectId, ...draft } });

export const updateDashboard = (id: string, draft: DashboardDraft) =>
  fetchJson<DashboardConfig>(`${ROUTES.dashboards}/${encodeURIComponent(id)}`, { method: "PUT", body: draft });

export const deleteDashboard = (id: string) =>
  fetchJson<void>(`${ROUTES.dashboards}/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Restores the project default dashboard to its factory composition (R-DB-7). */
export const resetDefaultDashboard = (id: string) =>
  fetchJson<DashboardConfig>(`${ROUTES.dashboards}/${encodeURIComponent(id)}/reset`, { method: "POST" });

// -- monitoring points (02) --------------------------------------------------------------------------------

const siteBase = (siteId: string) => `/api/analytics/sites/${encodeURIComponent(siteId)}`;
export type Period = { from?: string; to?: string; validatedOnly?: boolean };

export const fetchSiteSummary = (projectId: string, signal?: AbortSignal) =>
  fetchJson<SiteSummary>("/api/analytics/site-summary", { query: { projectId }, signal });

export const fetchSiteKpis = (siteId: string, p: Period, signal?: AbortSignal) =>
  fetchJson<SiteKpis>(`${siteBase(siteId)}/kpis`, { query: p, signal });

export const fetchSiteMeta = (siteId: string, signal?: AbortSignal) =>
  fetchJson<SiteMeta>(`${siteBase(siteId)}/meta`, { signal });

export const fetchSiteOrigins = (siteId: string, p: Period, signal?: AbortSignal) =>
  fetchJson<ShareTable>(`${siteBase(siteId)}/origins`, { query: p, signal });

export const fetchSiteDestinations = (siteId: string, p: Period, signal?: AbortSignal) =>
  fetchJson<ShareTable>(`${siteBase(siteId)}/destinations`, { query: p, signal });

export const fetchSiteProfile = (siteId: string, p: Period, signal?: AbortSignal) =>
  fetchJson<SiteProfile>(`${siteBase(siteId)}/profile`, { query: p, signal });

export interface FlowSeries {
  asOf: string;
  provisionalShare: number;
  series: Series[];
  minCount?: number;
}

export const fetchFlowSeries = (siteId: string, p: Period, signal?: AbortSignal) =>
  fetchJson<FlowSeries>("/api/analytics/series", { query: { siteId, indicators: "entries,exits", ...p }, signal });

/** Figure of the flows overview: null value with `suppressed` when the minimal cell size hides it. */
export interface FlowFigure {
  value: number | null;
  suppressed: boolean;
}

/** GET /api/analytics/flows-overview (docs/api/analytics.md). A role the project has not configured is null. */
export interface FlowsOverview {
  from: string | null;
  to: string | null;
  asOf: string | null;
  provisionalShare: number;
  minCount: number;
  configured: { observed: boolean; entries: boolean; exits: boolean; transport: boolean };
  totals: { observed: FlowFigure | null; entries: FlowFigure | null; exits: FlowFigure | null };
  weekly: Series[];
  transport: ShareTable;
  sites: { id: string; code: string | null; name: string; type: string | null; passages: FlowFigure | null; entries: FlowFigure | null; exits: FlowFigure | null; share: number | null }[];
}

export const fetchFlowsOverview = (projectId: string, p: Period & { siteId?: string }, signal?: AbortSignal) =>
  fetchJson<FlowsOverview>("/api/analytics/flows-overview", { query: { projectId, ...p }, signal });

// -- health survey (03) ------------------------------------------------------------------------------------

export const fetchSurveyForms = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: SurveyForm[] }>(ROUTES.surveyForms, { query: { projectId }, signal }).then((r) => r.items);

export const fetchSurveySummary = (formId: string, p: Period & { siteId?: string }, signal?: AbortSignal) =>
  fetchJson<SurveySummary>(`${ROUTES.surveyForms}/${encodeURIComponent(formId)}/summary`, { query: p, signal });

export const fetchSurveyQuestions = (formId: string, p: Period & { siteId?: string }, signal?: AbortSignal) =>
  fetchJson<{ items: SurveyQuestion[] }>(`${ROUTES.surveyForms}/${encodeURIComponent(formId)}/questions`, {
    query: p,
    signal,
  }).then((r) => r.items);

// -- alerts shown under a key figure -----------------------------------------------------------------------

export interface AlertCounts {
  open: number;
  acknowledged: number;
  critical: number;
}

/** Counters of GET /alerts (docs/api/analytics.md); the list itself is not needed here. */
export const fetchAlertCounts = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ counts?: Partial<AlertCounts> }>("/api/analytics/alerts", { query: { projectId, status: "active", limit: 1 }, signal }).then(
    (r) => ({ open: r.counts?.open ?? 0, acknowledged: r.counts?.acknowledged ?? 0, critical: r.counts?.critical ?? 0 }),
  );
