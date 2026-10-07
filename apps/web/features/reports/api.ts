import type { DatasetState, ReportFormat } from "@mdp/shared";
import { apiFetch, apiUrl } from "@/features/shell/lib/api";

/**
 * Reports client (integrations zone). Parameters follow the zod schemas of `@mdp/shared` (integrations.ts).
 * Paths follow the proposals of docs/design/05-rapports.md until docs/api/integrations.md is published.
 */

export interface ReportTemplate {
  id: string;
  name: string;
  format: ReportFormat;
  version: number;
  active: boolean;
  placeholders: { key: string; title: string; kind: SectionKind }[];
}

export type SectionKind = "generated" | "template" | "manual";

export interface ReportParametersBody {
  period: { start: string; end: string; label: string; type: "custom" };
  states: DatasetState[];
  locale: "fr" | "en";
}

export interface ReportRecord {
  id: string;
  projectId: string;
  templateId: string;
  title: string;
}

export interface ReportSection {
  key: string;
  title: string;
  kind: SectionKind;
  hasData: boolean;
  aiDraftStatus: AiDraftStatus | null;
}

export type AiDraftStatus = "pending" | "accepted" | "edited" | "rejected";

export type PreviewBlock =
  | { type: "text"; parts: { text: string; computed?: boolean; source?: string }[] }
  | { type: "figure"; alt: string; summary: string }
  | { type: "manual"; body: string; savedAt: string | null };

export interface SectionPreview {
  key: string;
  title: string;
  blocks: PreviewBlock[];
  aiDraft: { text: string; model: string; generatedAt: string; status: AiDraftStatus } | null;
}

export type RunStatus = "queued" | "running" | "succeeded" | "failed";

export interface ReportRun {
  id: string;
  reportId: string;
  status: RunStatus;
  createdAt: string;
  author: string | null;
  parameters: ReportParametersBody & { templateName?: string };
  provisionalShare: number | null;
  files: { format: ReportFormat; name: string }[];
  error: string | null;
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
}

export function fetchTemplates(projectId: string | null, signal?: AbortSignal) {
  return apiFetch<{ items: ReportTemplate[] }>("/report-templates", { zone: "integrations", query: { projectId }, signal });
}

export function createReport(body: { projectId: string; templateId: string; title: string; parameters: ReportParametersBody }) {
  return apiFetch<ReportRecord>("/reports", { zone: "integrations", method: "POST", body });
}

export function generateRun(reportId: string, body: { parameters?: ReportParametersBody; includePendingDrafts?: boolean }) {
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
export function fetchAiPayload(body: { projectId: string; templateId: string; parameters: ReportParametersBody }) {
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
export function downloadUrl(runId: string, format: ReportFormat): string {
  return apiUrl(`/report-runs/${runId}/download`, { format }, "integrations");
}
