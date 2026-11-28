import { apiFetch } from "@/features/shell/lib/api";

/** Indicator packs client (docs/api/analytics.md, "Indicator packs"; server: apps/worker/analytics/src/packs.ts). */

export interface LocalizedLabel {
  fr: string;
  en?: string;
}

export interface PackRole {
  role: string;
  label: LocalizedLabel;
  /** Forms of the project whose questionnaire matches the role. */
  candidates: { formId: string; name: string; offline: boolean }[];
}

export interface PackStatus {
  key: string;
  label: LocalizedLabel;
  indicators: number;
  roles: PackRole[];
}

export interface PackResult {
  pack: string;
  forms: Record<string, { formId: string; name: string } | null>;
  created: string[];
  existing: string[];
  skipped: { code: string; reason: "form" | "questions"; missing?: string[] }[];
  settings: { sitePages: string[]; map: boolean };
}

export function fetchIndicatorPacks(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: PackStatus[] }>("/indicator-packs", { zone: "analytics", query: { projectId }, signal });
}

export function applyIndicatorPack(body: { projectId: string; pack: string; forms: Record<string, string> }) {
  return apiFetch<PackResult>("/indicator-packs", { zone: "analytics", method: "POST", body });
}
