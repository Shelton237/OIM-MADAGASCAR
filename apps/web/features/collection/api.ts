import type { SubmissionListSort, SubmissionListState } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Submission as listed by GET /api/ingestion/submissions (docs/api/ingestion.md): reception metadata, no answer. */
export interface SubmissionItem {
  id: string;
  koboId: string | null;
  formId: string;
  form: string;
  siteId: string | null;
  siteCode: string | null;
  site: string | null;
  submittedAt: string;
  observedOn: string | null;
  receivedVia: "webhook" | "catchup" | "manual";
  state: SubmissionListState;
  qualityFlags: string[];
  completeness: number | null;
  delayHours: number | null;
  locationLabel: string | null;
  datasetId: string | null;
  datasetCode: string | null;
}

export interface SubmissionsPage {
  items: SubmissionItem[];
  total: number;
  forms: { id: string; name: string; count: number; attention: number; unresolvedPlaces: number }[];
  summary: { total: number; attention: number; unresolvedPlaces: number; lastSubmittedAt: string | null };
}

export interface SubmissionsQuery {
  projectId: string;
  formId?: string;
  siteId?: string;
  state?: SubmissionListState;
  q?: string;
  from?: string;
  to?: string;
  sort?: SubmissionListSort;
  limit: number;
  offset: number;
}

export function fetchSubmissions(query: SubmissionsQuery, signal?: AbortSignal) {
  return apiFetch<SubmissionsPage>("/submissions", { zone: "ingestion", query: { ...query }, signal });
}
