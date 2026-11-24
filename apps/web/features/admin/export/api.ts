import type { DatasetState, ExportJobStatus, ExportKind, ExportMappingInput, ExportTrigger, ReportPeriod } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Integrations zone: export targets, mappings and jobs (R-IO-1 to R-IO-5, R-DH-1 to R-DH-4). Schemas in `@mdp/shared` integrations.ts. */

/**
 * Shapes read from the API (`targetView` and `jobView` in `@mdp/integrations`, docs/api/integrations.md).
 * Only the fields the console uses are declared; the contract test checks that each of them exists in the API view.
 */
export interface ExportTarget {
  id: string;
  name: string;
  kind: ExportKind;
  projectId: string | null;
  config: Record<string, unknown>;
  /** Write-only secret: the API says whether one is stored and, for secrets of 12+ characters, its last 4 characters. */
  secretSet: boolean;
  secretHint: string | null;
  exportableStates: DatasetState[];
  trigger: ExportTrigger;
  enabled: boolean;
  /** Real transmissions stay refused until the instance is validated (question Q11). */
  liveEnabled: boolean;
}

/** Scope stored on a job when it is created (`createExportJob`). */
export interface ExportJobScope {
  period: ReportPeriod;
  unitCodes: string[] | null;
  states: DatasetState[];
  force?: boolean;
}

/**
 * Summary stored on a job (JSON, its shape depends on the outcome): DHIS2 import counts and conflicts after a live
 * transfer, `dryRun`/`points` after a dry run, `skippedUnchanged` when nothing changed since the last transfer.
 */
export interface ExportJobSummary {
  dryRun?: boolean;
  points?: number;
  counts?: { imported?: number; updated?: number; ignored?: number; deleted?: number };
  conflicts?: unknown[];
  expected?: number;
  sent?: number;
  skippedUnchanged?: number;
  [key: string]: unknown;
}

export interface ExportJob {
  id: string;
  targetId: string;
  projectId: string;
  mode: "dry_run" | "live";
  status: ExportJobStatus;
  scope: ExportJobScope;
  createdAt: string;
  rowCount: number | null;
  summary: ExportJobSummary | null;
  error: string | null;
}

export type ImportSummaryView =
  | { kind: "counts"; imported: number; updated: number; ignored: number; deleted: number; conflicts: number }
  | { kind: "dryRun"; points: number }
  | { kind: "unchanged"; count: number };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Reads the parts of a job summary the console shows (R-DH-3). Unknown or partial shapes give null, never a guess. */
export function readImportSummary(summary: unknown): ImportSummaryView | null {
  if (!summary || typeof summary !== "object") return null;
  const s = summary as ExportJobSummary;
  if (s.counts && typeof s.counts === "object") {
    const c = s.counts;
    return {
      kind: "counts",
      imported: num(c.imported) ?? 0,
      updated: num(c.updated) ?? 0,
      ignored: num(c.ignored) ?? 0,
      deleted: num(c.deleted) ?? 0,
      conflicts: Array.isArray(s.conflicts) ? s.conflicts.length : 0,
    };
  }
  const points = num(s.points);
  if (s.dryRun === true && points !== null) return { kind: "dryRun", points };
  const unchanged = num(s.skippedUnchanged);
  if (unchanged !== null && num(s.sent) === 0) return { kind: "unchanged", count: unchanged };
  return null;
}

/** Period label of a job, empty when the stored scope has none. */
export function jobPeriodLabel(job: Pick<ExportJob, "scope">): string {
  return job.scope?.period?.label ?? "";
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
  return apiFetch<ExportJob & { duplicateOf: string | null }>("/export-jobs", { zone: "integrations", method: "POST", body });
}

export function retryJob(id: string) {
  return apiFetch<ExportJob>(`/export-jobs/${id}/retry`, { zone: "integrations", method: "POST", body: {} });
}
