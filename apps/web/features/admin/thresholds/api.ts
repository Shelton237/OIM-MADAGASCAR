import type { AlertView, CreateThresholdInput, ThresholdView, UpdateThresholdInput } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** Analytics zone: thresholds and alerts (R-AL-1 to R-AL-8). Schemas and views come from `@mdp/shared` analytics.ts. */

export interface IndicatorOption {
  id: string;
  code: string;
  name: string;
}

export function fetchIndicators(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: IndicatorOption[] }>("/indicators", { zone: "analytics", query: { projectId }, signal });
}

export function fetchThresholds(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: ThresholdView[] }>("/thresholds", { zone: "analytics", query: { projectId }, signal });
}

export function createThreshold(body: CreateThresholdInput) {
  return apiFetch<ThresholdView>("/thresholds", { zone: "analytics", method: "POST", body });
}

export function updateThreshold(id: string, body: UpdateThresholdInput) {
  return apiFetch<ThresholdView>(`/thresholds/${id}`, { zone: "analytics", method: "PATCH", body });
}

export function deleteThreshold(id: string) {
  return apiFetch<{ ok: boolean }>(`/thresholds/${id}`, { zone: "analytics", method: "DELETE" });
}

export function fetchAlerts(projectId: string, status: "active" | "all", limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: AlertView[]; total: number }>("/alerts", { zone: "analytics", query: { projectId, status, limit, offset }, signal });
}

export function acknowledge(id: string, note?: string) {
  return apiFetch<AlertView>(`/alerts/${id}/acknowledge`, { zone: "analytics", method: "POST", body: note ? { note } : {} });
}
