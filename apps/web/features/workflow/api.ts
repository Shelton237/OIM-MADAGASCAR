import { apiFetch, apiUrl } from "@/features/shell/lib/api";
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
  /** Set while validated / published: when the composition was frozen (ADR-0019). */
  frozenAt?: string | null;
  /** sha256 of the last frozen composition. */
  compositionSha256?: string | null;
  /** Records changed after validation sent the batch back to review; null once validated again. */
  changedAfterValidationAt?: string | null;
}

/** Quality flags of the usable records of a batch: records with an anomaly, and records per flag. */
export interface DatasetAnomalies {
  records: number;
  byFlag: { flag: string; count: number }[];
}

export type WorkflowLevels = 2 | 3;
export type RegionalMode = "in_platform" | "external";

export interface DatasetDetail extends DatasetListItem {
  allowedTransitions: AllowedTransition[];
  /** `four_eyes`: the caller submitted the batch and may not perform its next transition (ADR-0025). */
  blockers: { code: "unresolved_threads" | "four_eyes"; count: number }[];
  exportable: boolean;
  /** Circuit of the project (ADR-0025); absent in older answers. */
  workflow?: { levels: WorkflowLevels; fourEyes: boolean; regionalMode: RegionalMode };
  /** The caller may record the decision of the external regional tool on this batch. */
  regionalDecisionAllowed?: boolean;
  anomalies?: DatasetAnomalies;
  /** Usable records now and whether they still match the frozen composition (null when never frozen). */
  composition?: { count: number; sha256: string; matchesSnapshot: boolean | null };
  /** Names of the forms the usable records of the batch come from. */
  sources?: string[];
}

export interface DatasetSummary {
  states: { state: DataState; datasets: number; submissions: number }[];
  avgDaysIngestToPublish: number | null;
}

export interface DatasetListParams {
  projectId?: string | null;
  state?: DataState | "";
  /** Search in the code and the name of a batch. */
  q?: string;
  /** Days of the round in focus: batches whose period overlaps them (undated batches are always listed). */
  from?: string | null;
  to?: string | null;
  limit: number;
  offset: number;
}

export function fetchSummary(projectId: string | null, signal?: AbortSignal, period: { from?: string | null; to?: string | null } = {}) {
  return apiFetch<DatasetSummary>("/datasets/summary", { query: { projectId, from: period.from, to: period.to }, signal });
}

export function fetchDatasets(params: DatasetListParams, signal?: AbortSignal) {
  return apiFetch<{ items: DatasetListItem[]; total: number }>("/datasets", {
    query: { projectId: params.projectId, state: params.state, q: params.q || undefined, from: params.from, to: params.to, limit: params.limit, offset: params.offset },
    signal,
  });
}

export function fetchDataset(id: string, signal?: AbortSignal) {
  return apiFetch<DatasetDetail>(`/datasets/${id}`, { signal });
}

export function transitionDataset(id: string, body: { to: DataState; reason?: string; expectedVersion?: number }) {
  return apiFetch<DatasetDetail>(`/datasets/${id}/transitions`, { method: "POST", body });
}

export type RegionalDecision = "validated" | "rejected";

/** Mirrors regionalDecisionInputSchema of @mdp/shared (ADR-0025, external regional mode). */
export interface RegionalDecisionBody {
  decision: RegionalDecision;
  externalReference: string;
  decidedAt?: string;
  reason?: string;
  expectedVersion?: number;
}

export function recordRegionalDecision(id: string, body: RegionalDecisionBody) {
  return apiFetch<DatasetDetail>(`/datasets/${id}/regional-decision`, { method: "POST", body });
}

/** Download link of the hand-over file for the external regional tool (integrations zone). */
export function regionalExportUrl(id: string): string {
  return apiUrl(`/datasets/${id}/regional-export`, undefined, "integrations");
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
  /** Quality flags (ADR-0019): `incomplete`, `duplicate_suspected`, rule flags `<kind>:<field>`, normalisation flags. */
  qualityFlags?: string[];
  completeness?: number | null;
  delayHours?: number | null;
  duplicateOf?: string | null;
}

export function fetchRecords(datasetId: string, limit: number, offset: number, signal?: AbortSignal, anomalies = false) {
  return apiFetch<{ items: RecordItem[]; total: number }>(`/datasets/${datasetId}/records`, {
    query: { limit, offset, ...(anomalies ? { anomalies: "true" } : {}) },
    signal,
  });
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
  /** New value of the audit event (e.g. the rule of an automatic creation, the number of records attached). */
  details?: unknown;
}

/** History comes from the append-only audit log (R-AC-3). */
export function fetchHistory(datasetId: string, signal?: AbortSignal) {
  return apiFetch<{ items: HistoryEvent[] }>(`/datasets/${datasetId}/history`, { signal });
}

// ---- Automatic batching (docs/api/workflow.md "Automatic batching") -----------------------------------------------

export type BatchPeriod = "day" | "week" | "month";
export type BatchSplit = "none" | "form" | "site";
export const BATCH_PERIODS: readonly BatchPeriod[] = ["day", "week", "month"];
export const BATCH_SPLITS: readonly BatchSplit[] = ["none", "form", "site"];
export const BATCH_INITIAL_STATES: readonly DataState[] = ["ingested", "provisional"];

/** Mirrors batchingRuleSchema of @mdp/db; the server validates the rule and fills the defaults. */
export interface BatchingRule {
  period: BatchPeriod;
  splitBy: BatchSplit;
  timezone: string;
  autoCreate: boolean;
  initialState: DataState;
  labelPattern: string;
}

export interface BatchingStatus {
  projectId: string;
  rule: BatchingRule;
  isDefault: boolean;
  /** Submissions of the project in no batch: invisible to most roles and never exportable. */
  unbatched: number;
  canConfigure: boolean;
}

export interface BatchingRunResult {
  projectId: string;
  candidates: number;
  attached: number;
  created: { id: string; code: string; followUpOf: string | null }[];
  datasets: number;
  unbatched: number;
}

/** Answers 403 to callers without dataset:manage: the screen then shows no batching panel. */
export function fetchBatching(projectId: string, signal?: AbortSignal) {
  return apiFetch<BatchingStatus>("/datasets/batching", { query: { projectId }, signal });
}

export function updateBatchingRule(projectId: string, rule: BatchingRule) {
  return apiFetch<BatchingStatus>("/datasets/batching", { method: "PUT", query: { projectId }, body: rule });
}

export function runBatching(projectId: string) {
  return apiFetch<BatchingRunResult>("/datasets/batching/run", { method: "POST", body: { projectId } });
}
