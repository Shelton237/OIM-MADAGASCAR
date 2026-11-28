import { apiFetch } from "@/features/shell/lib/api";
import type { RoundSummary } from "@/features/shell/lib/context-api";

export interface ProjectRecord {
  id: string;
  countryId: string;
  code: string;
  name: string;
  description: string | null;
  status: string;
}

export type RoundStatus = "planned" | "ongoing" | "closed" | "published";
export const ROUND_STATUSES: readonly RoundStatus[] = ["planned", "ongoing", "closed", "published"];

export function fetchProject(id: string, signal?: AbortSignal) {
  return apiFetch<ProjectRecord>(`/projects/${encodeURIComponent(id)}`, { signal });
}

/** Renames, describes, archives ("archived") or restores ("active"). The server audits; nothing is ever deleted. */
export function updateProject(id: string, body: { name?: string; description?: string | null; status?: "active" | "archived" }) {
  return apiFetch<ProjectRecord>(`/projects/${encodeURIComponent(id)}`, { method: "PATCH", body });
}

export function fetchProjectRounds(id: string, signal?: AbortSignal) {
  return apiFetch<{ items: RoundSummary[] }>(`/projects/${encodeURIComponent(id)}/rounds`, { signal });
}

/** Creates the round when `id` is absent (the application assigns the identifier), updates it otherwise. */
export function saveProjectRound(projectId: string, body: { id?: string; label: string; from: string; to: string; status: RoundStatus }) {
  return apiFetch<RoundSummary>(`/projects/${encodeURIComponent(projectId)}/rounds`, { method: "POST", body });
}
