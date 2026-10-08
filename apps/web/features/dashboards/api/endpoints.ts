import { buildUrl, fetchJson } from "./http";
import { specToParams } from "../lib/filters";
import type {
  AdminUnit,
  DashboardConfig,
  DashboardDraft,
  DashboardSummary,
  FormField,
  FormSummary,
  Indicator,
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
  adminUnits: "/api/geo/admin-units",
  forms: "/api/ingestion/forms",
  surveyForms: "/api/analytics/survey",
} as const;

// -- metadata used by filters and the widget editor --------------------------------------------------------

export const fetchIndicators = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: Indicator[] }>(ROUTES.indicators, { query: { projectId }, signal }).then((r) => r.items);

export const fetchSites = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: Site[] }>(ROUTES.sites, { query: { projectId }, signal }).then((r) => r.items);

export const fetchAdminUnits = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: AdminUnit[] }>(ROUTES.adminUnits, { query: { projectId }, signal }).then((r) => r.items);

export const fetchForms = (projectId: string, signal?: AbortSignal) =>
  fetchJson<{ items: FormSummary[] }>(ROUTES.forms, { query: { projectId }, signal }).then((r) => r.items);

/** Fields of a form come from the dynamic schema of the ingestion module (R-KB-2); nothing is hard-coded. */
export const fetchFormFields = (formId: string, signal?: AbortSignal) =>
  fetchJson<{ fields: FormField[] }>(`${ROUTES.forms}/${encodeURIComponent(formId)}/schema`, { signal }).then(
    (r) => r.fields,
  );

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
