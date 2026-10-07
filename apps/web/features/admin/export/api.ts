import type { DatasetState, ExportJobStatus, ExportKind, ExportMappingInput, ExportTrigger } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Integrations zone: export targets, mappings and jobs (R-IO-1 to R-IO-5, R-DH-1 to R-DH-4). Schemas in `@mdp/shared` integrations.ts. */

export interface ExportTarget {
  id: string;
  name: string;
  kind: ExportKind;
  projectId: string | null;
  config: Record<string, unknown>;
  /** Write-only secret: only the last characters are returned. */
  secretLast4: string | null;
  exportableStates: DatasetState[];
  trigger: ExportTrigger;
  enabled: boolean;
  /** Real transmissions stay refused until the instance is validated (question Q11). */
  liveEnabled: boolean;
}

export interface ExportJob {
  id: string;
  targetId: string;
  mode: "dry_run" | "live";
  status: ExportJobStatus;
  periodLabel: string;
  createdAt: string;
  rowCount: number | null;
  importSummary: string | null;
  error: string | null;
}

export function fetchTargets(signal?: AbortSignal) {
  return apiFetch<{ items: ExportTarget[] }>("/export-targets", { zone: "integrations", signal });
}

export function updateTarget(id: string, body: Partial<Pick<ExportTarget, "trigger" | "enabled" | "liveEnabled">> & { secret?: string | null }) {
  return apiFetch<ExportTarget>(`/export-targets/${id}`, { zone: "integrations", method: "PATCH", body });
}

export function fetchMappings(id: string, signal?: AbortSignal) {
  return apiFetch<{ mappings: ExportMappingInput[] }>(`/export-targets/${id}/mappings`, { zone: "integrations", signal });
}

export function saveMappings(id: string, mappings: ExportMappingInput[]) {
  return apiFetch<{ mappings: ExportMappingInput[] }>(`/export-targets/${id}/mappings`, { zone: "integrations", method: "PUT", body: { mappings } });
}

export function fetchJobs(targetId: string, signal?: AbortSignal) {
  return apiFetch<{ items: ExportJob[] }>("/export-jobs", { zone: "integrations", query: { targetId }, signal });
}

export function createJob(body: {
  targetId: string;
  projectId: string;
  period: { start: string; end: string; label: string; type: "custom" };
  mode: "dry_run" | "live";
}) {
  return apiFetch<ExportJob>("/export-jobs", { zone: "integrations", method: "POST", body });
}

export function retryJob(id: string) {
  return apiFetch<ExportJob>(`/export-jobs/${id}/retry`, { zone: "integrations", method: "POST", body: {} });
}
