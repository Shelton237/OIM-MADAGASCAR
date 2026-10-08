import { apiFetch } from "./api";

/** Calls used by the shell itself (context bar, alert bell, disclaimer). Contracts: docs/design/00 and 06, docs/api/*.md. */
export interface ProjectSummary {
  id: string;
  countryId: string;
  code: string;
  name: string;
  description?: string | null;
  status?: string;
}

export interface RoundSummary {
  id: string;
  label: string;
  /** ISO dates of the round (docs/api/core-settings.md). */
  from?: string;
  to?: string;
  status?: string;
}

/** Subset of AlertView (@mdp/shared analytics.ts) used by the bell. */
export interface AlertSummary {
  id: string;
  projectId: string;
  thresholdName: string;
  targetName: string | null;
  severity: "warning" | "critical";
  status: "open" | "acknowledged" | "resolved";
  raisedAt: string;
  acknowledgedAt: string | null;
}

export function alertTitle(a: Pick<AlertSummary, "thresholdName" | "targetName">): string {
  return a.targetName ? `${a.thresholdName} - ${a.targetName}` : a.thresholdName;
}

export function fetchProjectList(signal?: AbortSignal) {
  return apiFetch<{ items: ProjectSummary[] }>("/projects", { signal });
}

/** Rounds (periods) of a project. Proposal of 05-rapports.md: GET /api/core/periods?projectId=. */
export function fetchRounds(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: RoundSummary[] }>("/periods", { query: { projectId }, signal });
}

export interface DisclaimerSettings {
  /** One text per locale; an empty value means "use the default wording". */
  text: { fr?: string; en?: string };
}

/** Configurable disclaimer text (R-VW-1). Proposal: GET /api/core/settings/disclaimer, readable by any signed-in user. */
export function fetchDisclaimer(signal?: AbortSignal) {
  return apiFetch<DisclaimerSettings>("/settings/disclaimer", { signal });
}

export function saveDisclaimer(body: DisclaimerSettings) {
  return apiFetch<DisclaimerSettings>("/settings/disclaimer", { method: "PUT", body });
}

export function fetchOpenAlerts(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: AlertSummary[]; total?: number }>("/alerts", {
    zone: "analytics",
    query: { projectId, status: "open", limit: 10 },
    signal,
  });
}

export function acknowledgeAlert(id: string) {
  return apiFetch<AlertSummary>(`/alerts/${id}/acknowledge`, { zone: "analytics", method: "POST", body: {} });
}
