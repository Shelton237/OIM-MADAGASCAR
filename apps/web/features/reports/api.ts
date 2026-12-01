import type { DatasetState, ReportFormat, ReportLocale } from "@mdp/shared";
import { ApiError, apiFetch, apiUrl } from "@/features/shell/lib/api";

/**
 * Reports client (integrations zone). Parameters follow the zod schemas of `@mdp/shared` (integrations.ts).
 * Paths and shapes: docs/api/integrations.md, "Reports screen contract".
 */

export interface ReportTemplate {
  id: string;
  name: string;
  format: ReportFormat;
  version: number;
  active: boolean;
  placeholders: { key: string; title: string; kind: SectionKind }[];
  /** Sections of the project layout (same list as `placeholders` when a layout exists). */
  sections?: { key: string; title: string; kind: SectionKind }[];
}

export type SectionKind = "generated" | "template" | "manual";

export interface ReportParametersBody {
  period: { start: string; end: string; label: string; type: "custom" };
  states: DatasetState[];
  /** Language of the deliverable (fr, en, mg; ADR-0030), independent of the interface language. */
  locale: ReportLocale;
}

export interface ReportRecord {
  id: string;
  projectId: string;
  templateId: string;
  title: string;
  parameters?: ReportParametersBody;
}

export interface ReportSection {
  key: string;
  title: string;
  kind: SectionKind;
  hasData: boolean;
  aiDraftStatus: AiDraftStatus | null;
}

export type AiDraftStatus = "pending" | "accepted" | "edited" | "rejected";

/** One series of a line figure; `x` is an ISO date. */
export interface FigureSeries {
  key: string;
  label: string;
  points: { x: string; y: number }[];
}

export interface FigureBar {
  key: string;
  label: string;
  value: number;
  /** Value as written by the server, for example "38 %". */
  display: string;
}

/** Contract: docs/api/integrations.md, "Reports screen contract". */
export type PreviewBlock =
  | { type: "heading"; text: string }
  | { type: "text"; parts: { text: string; computed?: boolean; source?: string }[] }
  | { type: "figure"; kind: "line"; caption: string; alt: string; summary: string; series: FigureSeries[] }
  | { type: "figure"; kind: "bars"; caption: string; alt: string; summary: string; bars: FigureBar[] }
  | { type: "manual"; body: string; savedAt: string | null };

export interface SectionPreview {
  key: string;
  title: string;
  kind?: SectionKind;
  /** 1-based position and number of sections; `footer` is the ready-made "4 / 10". */
  index?: number;
  total?: number;
  footer?: string;
  runningTitle?: string;
  /** The parameters include states outside validated and published. */
  provisional?: boolean;
  /** `submissions`: submissions in batches of these states dated within the period (absent or null when not counted). */
  dataState?: { states: DatasetState[]; provisional: boolean; dataAsOf: string | null; submissions?: number | null };
  blocks: PreviewBlock[];
  /** `checks.unverifiedNumbers`: numbers of the draft absent from the payload sent (to check before accepting). */
  aiDraft: { text: string; model: string; generatedAt: string; status: AiDraftStatus; checks?: { unverifiedNumbers: string[] } } | null;
}

export type RunStatus = "queued" | "running" | "succeeded" | "failed";
/** Word, Excel, or the PDF copy made by the conversion service. */
export type FileFormat = ReportFormat | "pdf";

export interface ReportRun {
  id: string;
  reportId: string;
  status: RunStatus;
  createdAt: string;
  author: string | null;
  parameters: ReportParametersBody & { templateName?: string };
  provisionalShare: number | null;
  files: { format: FileFormat; name: string }[];
  error: string | null;
  /** Only in the list of all projects (`GET /report-runs`). */
  reportTitle?: string;
  projectName?: string;
}

/** What the platform can do with reports: PDF copies (conversion service) and e-mail distribution (SMTP). */
export interface ReportCapabilities {
  pdf: boolean;
  mail: boolean;
}

export interface DeliverySchedule {
  frequency: "daily" | "weekly" | "monthly";
  hour: number;
  minute: number;
  weekday?: number;
  dayOfMonth?: number;
  periodType: "weekly" | "monthly" | "quarterly" | "yearly";
}

export interface DistributionBody {
  enabled: boolean;
  schedule: DeliverySchedule | null;
  onPublish: boolean;
  recipients: string[];
  /** Platform users who receive the report (their address is read at send time). */
  recipientUserIds?: string[];
  /** Distribute even though the report includes provisional data (explicit choice, the e-mail carries a warning). */
  allowProvisional?: boolean;
  formats: FileFormat[];
  annexTemplateId: string | null;
}

/** Contract: docs/api/integrations.md, "Scheduled reports and distribution". */
export interface DistributionView {
  reportId: string;
  templateFormat: ReportFormat;
  distribution: (DistributionBody & { configuredBy: string | null; updatedAt: string }) | null;
  nextRunAt: string | null;
  /** The report states allow distribution without the explicit provisional choice (validated and published only). */
  eligible: boolean;
  /** The report includes provisional states: distribution needs `allowProvisional`. */
  provisional?: boolean;
  capabilities: ReportCapabilities;
}

export type DeliveryStatus = "queued" | "generating" | "retry_wait" | "sent" | "blocked" | "failed";
export type DeliveryTrigger = "manual" | "scheduled" | "on_publish";

export interface Delivery {
  id: string;
  reportId: string;
  trigger: DeliveryTrigger;
  period: { start: string; end: string; label: string };
  recipients: string[];
  formats: FileFormat[];
  status: DeliveryStatus;
  reason: string | null;
  error: string | null;
  attempts: number;
  files: { name: string; format: FileFormat; sha256: string; size: number }[];
  createdAt: string;
  finishedAt: string | null;
}

export type CatalogGroupKey = "meta" | "indicators" | "comparison" | "loops" | "charts" | "alerts" | "sections" | "ai";

export interface Catalog {
  locale: ReportLocale;
  indicatorsKnown: boolean;
  groups: { key: CatalogGroupKey; items: { tag: string; snippet: string; label: string }[] }[];
}

export type TemplateIssueReason = "unknown_syntax" | "unknown_indicator" | "invalid_chart" | "not_breakdown";

export interface TemplateIssue {
  name: string;
  reason: TemplateIssueReason;
  detail?: string;
}

export interface TemplateCheck {
  format: ReportFormat;
  placeholders: { name: string; kind: string }[];
  issues: TemplateIssue[];
  ok: boolean;
}

export interface AiSettings {
  /** The administrator authorised AI drafting for this project. */
  allowed: boolean;
  enabled: boolean;
  provider: string | null;
  model: string | null;
}

export interface AiPayload {
  provider: string;
  model: string;
  /** Aggregated, non-personal figures only (R-RP-7). */
  payload: unknown;
  /** Instructions sent with the payload (generic rules and the project's drafting context). */
  systemPrompt?: string;
}

export function fetchTemplates(projectId: string | null, signal?: AbortSignal) {
  return apiFetch<{ items: ReportTemplate[] }>("/report-templates", { zone: "integrations", query: { projectId }, signal });
}

/** Reports of a project; used to reuse the report of the same template and period instead of stacking duplicates. */
export function fetchReports(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: ReportRecord[] }>("/reports", { zone: "integrations", query: { projectId }, signal });
}

export function createReport(body: { projectId: string; templateId: string; title: string; parameters: ReportParametersBody }) {
  return apiFetch<ReportRecord>("/reports", { zone: "integrations", method: "POST", body });
}

export function generateRun(reportId: string, body: { parameters?: ReportParametersBody; includePendingDrafts?: boolean; pdf?: boolean }) {
  return apiFetch<ReportRun>(`/reports/${reportId}/runs`, { zone: "integrations", method: "POST", body });
}

export function fetchRuns(reportId: string, signal?: AbortSignal) {
  return apiFetch<{ items: ReportRun[] }>(`/reports/${reportId}/runs`, { zone: "integrations", signal });
}

export function fetchSections(reportId: string, signal?: AbortSignal) {
  return apiFetch<{ items: ReportSection[] }>(`/reports/${reportId}/sections`, { zone: "integrations", signal });
}

export function fetchPreview(reportId: string, section: string, signal?: AbortSignal) {
  return apiFetch<SectionPreview>(`/reports/${reportId}/preview`, { zone: "integrations", query: { section }, signal });
}

export function saveManualSection(reportId: string, section: string, body: string) {
  return apiFetch<{ savedAt: string }>(`/reports/${reportId}/sections/${section}`, { zone: "integrations", method: "PUT", body: { body } });
}

export function fetchAiSettings(projectId: string, signal?: AbortSignal) {
  return apiFetch<AiSettings>("/ai-settings", { zone: "integrations", query: { projectId }, signal });
}

export function setAiEnabled(projectId: string, enabled: boolean) {
  return apiFetch<AiSettings>("/ai-settings", { zone: "integrations", method: "PUT", body: { projectId, enabled } });
}

/** What would be sent to the AI provider for these parameters; nothing is sent by this call. */
export function fetchAiPayload(body: { projectId: string; templateId: string; parameters: ReportParametersBody; sections?: string[] }) {
  return apiFetch<AiPayload>("/ai-payload", { zone: "integrations", method: "POST", body });
}

export function requestAiDraft(reportId: string) {
  return apiFetch<{ items: SectionPreview[] }>(`/reports/${reportId}/ai-draft`, {
    zone: "integrations",
    method: "POST",
    body: { confirmPayloadReviewed: true },
  });
}

export type DraftReview = { action: "accept" } | { action: "reject" } | { action: "edit"; text: string };

export function reviewAiDraft(reportId: string, section: string, body: DraftReview) {
  return apiFetch<SectionPreview>(`/reports/${reportId}/sections/${section}/ai-draft`, { zone: "integrations", method: "PATCH", body });
}

/** Plain link: the browser downloads the file with its session cookie. */
/** Versions of every report of the projects the user can read, most recent first. */
export function fetchAllRuns(signal?: AbortSignal) {
  return apiFetch<{ items: ReportRun[]; total: number }>("/report-runs", { zone: "integrations", query: { limit: 100 }, signal });
}

export function downloadUrl(runId: string, format: FileFormat): string {
  return apiUrl(`/report-runs/${runId}/download`, { format }, "integrations");
}

/** PDF and e-mail capabilities of the platform (the screen hides what is not configured). */
export function fetchReportSettings(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ capabilities?: ReportCapabilities }>("/report-settings", { zone: "integrations", query: { projectId }, signal });
}

export function fetchDistribution(reportId: string, signal?: AbortSignal) {
  return apiFetch<DistributionView>(`/reports/${reportId}/distribution`, { zone: "integrations", signal });
}

export function saveDistribution(reportId: string, body: DistributionBody) {
  return apiFetch<DistributionView>(`/reports/${reportId}/distribution`, { zone: "integrations", method: "PUT", body });
}

export function fetchDeliveries(reportId: string, signal?: AbortSignal) {
  return apiFetch<{ items: Delivery[] }>(`/reports/${reportId}/deliveries`, { zone: "integrations", signal });
}

/** "Send now": the report period, the saved recipients and formats; the worker generates and sends. */
export function sendDelivery(reportId: string) {
  return apiFetch<Delivery>(`/reports/${reportId}/deliveries`, { zone: "integrations", method: "POST", body: {} });
}

export function fetchCatalog(projectId: string, locale: ReportLocale, signal?: AbortSignal) {
  return apiFetch<Catalog>("/report-catalog", { zone: "integrations", query: { projectId, locale }, signal });
}

/** Plain link to the sample template (.docx, or the .pptx deck) holding every field of the project. */
export function sampleTemplateUrl(projectId: string, locale: ReportLocale, format: "docx" | "pptx" = "docx"): string {
  return apiUrl("/report-catalog/sample", { projectId, locale, format }, "integrations");
}

/** Administrator upload of a template file (.docx, .xlsx, .pptx); a new upload under an existing name is its next version. */
export async function uploadTemplate(file: File, name: string): Promise<ReportTemplate & { issues: TemplateIssue[] }> {
  const form = new FormData();
  form.append("name", name);
  form.append("file", file);
  const url = new URL(apiUrl("/report-templates", undefined, "integrations"), typeof window !== "undefined" ? window.location.origin : "http://localhost");
  const res = await fetch(url, { method: "POST", body: form, credentials: "same-origin", cache: "no-store" });
  const payload = (await res.json().catch(() => null)) as ((ReportTemplate & { issues: TemplateIssue[] }) & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok) throw new ApiError(res.status, payload?.error?.code ?? "http_error", payload?.error?.message ?? res.statusText);
  return payload as ReportTemplate & { issues: TemplateIssue[] };
}

/** Dry run of a template file: fields found and fields the project cannot fill. Nothing is stored. */
export async function validateTemplate(projectId: string, file: File, locale: ReportLocale): Promise<TemplateCheck> {
  const form = new FormData();
  form.append("projectId", projectId);
  form.append("locale", locale);
  form.append("file", file);
  // Absolute URL: the same request then works in the browser and under Node (tests), which rejects relative URLs.
  const url = new URL(apiUrl("/report-templates/validate", undefined, "integrations"), typeof window !== "undefined" ? window.location.origin : "http://localhost");
  const res = await fetch(url, { method: "POST", body: form, credentials: "same-origin", cache: "no-store" });
  const payload = (await res.json().catch(() => null)) as (TemplateCheck & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok) throw new ApiError(res.status, payload?.error?.code ?? "http_error", payload?.error?.message ?? res.statusText);
  return payload as TemplateCheck;
}
