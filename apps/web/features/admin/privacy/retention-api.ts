import type { RetentionPolicy } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Retention of personal data and erasure of one submission (ADR-0022; docs/api/core.md "Retention"). settings:manage. */

export interface ProjectRetention {
  projectId: string;
  projectName: string;
  policy: RetentionPolicy;
  isDefault: boolean;
  updatedAt: string | null;
}

export interface SubmissionMatch {
  id: string;
  koboUuid: string;
  koboId: number | null;
  rootUuid: string | null;
  formId: string;
  formName: string;
  projectId: string | null;
  submittedAt: string;
  live: boolean;
  payloadPurgedAt: string | null;
  payloadPurgeKind: "erased" | "minimised" | null;
}

export function fetchRetention(signal?: AbortSignal) {
  return apiFetch<{ defaults: RetentionPolicy; items: ProjectRetention[] }>("/retention", { signal });
}

export function saveRetention(body: { projectId: string } & Partial<RetentionPolicy>) {
  return apiFetch<ProjectRetention>("/retention", { method: "PUT", body });
}

/** A KoBo `_uuid` (UUID) or numeric `_id`, as typed by the administrator; null when it is neither. */
export function parseSubmissionRef(text: string): { koboUuid: string } | { koboId: number } | null {
  const t = text.trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return { koboUuid: t.toLowerCase() };
  if (/^\d{1,15}$/.test(t) && Number(t) > 0) return { koboId: Number(t) };
  return null;
}

export function findSubmissions(ref: { koboUuid: string } | { koboId: number }, signal?: AbortSignal) {
  return apiFetch<{ items: SubmissionMatch[] }>("/retention/submissions", { query: ref, signal });
}

export function eraseSubmission(body: ({ koboUuid: string } | { koboId: number }) & { reason: string }) {
  return apiFetch<{ erased: number; submissions: SubmissionMatch[] }>("/retention/submissions", { method: "POST", body });
}
