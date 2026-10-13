import { apiFetch } from "@/features/shell/lib/api";
import type { DataState } from "@/features/shell/lib/states";

/** Validation workflow client. Contract: docs/api/workflow.md (backend-core). Every decision comes from the server. */

export interface AllowedTransition {
  to: DataState;
  /** Mirrors TransitionRule.requireReason of @mdp/shared. */
  requireReason: boolean;
}

export interface LastAction {
  label: string;
  at: string;
  actor: string | null;
}

export interface DatasetListItem {
  id: string;
  /** Human readable batch identifier, for example "S11" or "R2". */
  code: string;
  name?: string | null;
  projectId: string;
  projectName: string;
  periodLabel: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  submissionCount: number;
  state: DataState;
  /** True until the state is validated or published (display the disclaimer, R-VW-1). */
  provisional: boolean;
  /** Optimistic locking version, echoed on every transition. */
  version: number;
  note: string | null;
  lastAction: LastAction | null;
}

export interface DatasetDetail extends DatasetListItem {
  allowedTransitions: AllowedTransition[];
  blockers: { code: "unresolved_threads"; count: number }[];
  exportable: boolean;
}

export interface DatasetSummary {
  states: { state: DataState; datasets: number; submissions: number }[];
  avgDaysIngestToPublish: number | null;
}

export interface DatasetListParams {
  projectId?: string | null;
  state?: DataState | "";
  limit: number;
  offset: number;
}

export function fetchSummary(projectId: string | null, signal?: AbortSignal) {
  return apiFetch<DatasetSummary>("/datasets/summary", { query: { projectId }, signal });
}

export function fetchDatasets(params: DatasetListParams, signal?: AbortSignal) {
  return apiFetch<{ items: DatasetListItem[]; total: number }>("/datasets", {
    query: { projectId: params.projectId, state: params.state, limit: params.limit, offset: params.offset },
    signal,
  });
}

export function fetchDataset(id: string, signal?: AbortSignal) {
  return apiFetch<DatasetDetail>(`/datasets/${id}`, { signal });
}

export function transitionDataset(id: string, body: { to: DataState; reason?: string; expectedVersion?: number }) {
  return apiFetch<DatasetDetail>(`/datasets/${id}/transitions`, { method: "POST", body });
}

export type CommentLevel = "dataset" | "record" | "field";

export interface CommentAuthor {
  id: string;
  name: string;
  roles?: string[];
}

export interface Reply {
  id: string;
  parentId: string;
  author: CommentAuthor;
  body: string;
  createdAt: string;
}

export interface CommentThread {
  id: string;
  level: CommentLevel;
  submissionId: string | null;
  fieldName: string | null;
  author: CommentAuthor;
  body: string;
  createdAt: string;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: { id: string; name: string } | null;
  replies: Reply[];
}

export function fetchComments(datasetId: string, signal?: AbortSignal) {
  return apiFetch<{ items: CommentThread[] }>(`/datasets/${datasetId}/comments`, { signal });
}

/** Mirrors createCommentInputSchema of @mdp/shared. A reply passes parentId and inherits the target of its thread. */
export interface NewComment {
  body: string;
  level?: CommentLevel;
  submissionId?: string;
  fieldName?: string;
  parentId?: string;
}

export function postComment(datasetId: string, body: NewComment) {
  return apiFetch<CommentThread>(`/datasets/${datasetId}/comments`, { method: "POST", body });
}

export function setThreadResolved(threadId: string, resolved: boolean) {
  return apiFetch<CommentThread>(`/comments/${threadId}/resolve`, { method: "POST", body: { resolved } });
}

/** A business answer of a record; `label` holds the form choice label per language code, null for free text. */
export interface RecordValue {
  field: string;
  value: string;
  label: Record<string, string> | null;
}

/** One record of a batch: business columns (keys come from the project configuration server-side) and comment counters. */
export interface RecordItem {
  submissionId: string;
  submittedAt?: string | null;
  eventAt?: string | null;
  site?: { code: string; name: string } | null;
  direction?: RecordValue | null;
  origin?: RecordValue | null;
  destination?: RecordValue | null;
  commentCount: number;
  openThreads: number;
}

export function fetchRecords(datasetId: string, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: RecordItem[]; total: number }>(`/datasets/${datasetId}/records`, { query: { limit, offset }, signal });
}

export interface HistoryEvent {
  at: string;
  actor: string | null;
  action: string;
  from: string | null;
  to: string | null;
  reason: string | null;
  /** Rebuilt from the batch itself when the audit log holds no transition for it. */
  derived?: boolean;
}

/** History comes from the append-only audit log (R-AC-3). */
export function fetchHistory(datasetId: string, signal?: AbortSignal) {
  return apiFetch<{ items: HistoryEvent[] }>(`/datasets/${datasetId}/history`, { signal });
}
