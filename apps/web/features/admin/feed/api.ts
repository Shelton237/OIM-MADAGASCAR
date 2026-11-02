import type { CreateFeedTokenInput, FeedScope } from "@mdp/shared";
import { apiFetch, apiUrl } from "@/features/shell/lib/api";

/** Validated data feed (ADR-0029): partner tokens and their access journal. Contract: docs/api/integrations.md. */

export interface FeedToken {
  id: string;
  projectId: string;
  label: string;
  tokenHint: string;
  scope: FeedScope;
  expiresAt: string | null;
  revokedAt: string | null;
  lastAccessAt: string | null;
  requestCount: number;
  rowCount: number;
  createdAt: string;
  status: "active" | "expired" | "revoked";
}

export interface FeedAccess {
  accessedAt: string;
  collection: string;
  format: string;
  period: { from?: string; to?: string } | null;
  status: number;
  rowCount: number;
  durationMs: number;
}

export function fetchFeedTokens(projectId: string, signal?: AbortSignal) {
  return apiFetch<{ items: FeedToken[] }>("/feed-tokens", { zone: "integrations", query: { projectId }, signal });
}

/** The clear `token` is only present in this answer. */
export function createFeedToken(body: CreateFeedTokenInput) {
  return apiFetch<FeedToken & { token: string }>("/feed-tokens", { zone: "integrations", method: "POST", body });
}

export function revokeFeedToken(id: string) {
  return apiFetch<FeedToken>(`/feed-tokens/${id}`, { zone: "integrations", method: "DELETE" });
}

export function fetchFeedAccesses(id: string, signal?: AbortSignal) {
  return apiFetch<{ items: FeedAccess[] }>(`/feed-tokens/${id}/accesses`, { zone: "integrations", query: { limit: 20 }, signal });
}

/** Absolute URL of the OData service document of a project, as pasted in Power BI. */
export function feedServiceUrl(projectCode: string): string {
  const path = apiUrl(`/feed/${encodeURIComponent(projectCode)}`, undefined, "integrations");
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}
