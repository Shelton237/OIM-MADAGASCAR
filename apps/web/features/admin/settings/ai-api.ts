import { AI_PROTOCOLS, ANTHROPIC_DEFAULT_ENDPOINT, type AiProtocol, type ReportLocale } from "@mdp/shared";
import { apiFetch } from "@/features/shell/lib/api";

/** AI provider and per-project AI settings (docs/api/integrations.md, "AI narrative"). The key is write-only. */

export { AI_PROTOCOLS, type AiProtocol };

export type AiProviderView =
  | { configured: false }
  | {
      configured: true;
      protocol: AiProtocol;
      endpoint: string;
      model: string;
      apiVersion: string | null;
      timeoutSeconds: number;
      maxOutputTokens: number;
      temperature: number;
      credentialsSet: boolean;
      credentialsHint: string | null;
      updatedAt: string;
    };

export interface AiProviderBody {
  protocol: AiProtocol;
  endpoint?: string;
  model: string;
  apiVersion?: string | null;
  /** Omit to keep the stored key (same origin only); null removes it. */
  apiKey?: string | null;
  timeoutSeconds: number;
  maxOutputTokens: number;
  temperature: number;
}

export interface AiProviderTest {
  ok: boolean;
  latencyMs: number;
  model: string | null;
  error?: string;
  message?: string;
  structured?: boolean;
}

/** One text per deliverable language (ADR-0030). */
export type ContextTexts = Record<ReportLocale, string | null>;

export interface ProjectAi {
  projectId: string;
  enabled: boolean;
  /** Drafting context per language, with optional style examples per language. */
  context: (ContextTexts & { examples?: ContextTexts | null }) | null;
}

export function fetchAiProvider(signal?: AbortSignal) {
  return apiFetch<AiProviderView>("/ai/provider", { zone: "integrations", signal });
}

export function saveAiProvider(body: AiProviderBody) {
  return apiFetch<AiProviderView>("/ai/provider", { zone: "integrations", method: "PUT", body });
}

export function testAiProvider() {
  return apiFetch<AiProviderTest>("/ai/provider/test", { zone: "integrations", method: "POST", body: {} });
}

export function fetchProjectAi(projectId: string, signal?: AbortSignal) {
  return apiFetch<ProjectAi>(`/projects/${projectId}/ai`, { zone: "integrations", signal });
}

export function saveProjectAi(projectId: string, body: { enabled?: boolean; context?: ContextTexts & { examples?: ContextTexts | null } }) {
  return apiFetch<ProjectAi>(`/projects/${projectId}/ai`, { zone: "integrations", method: "PUT", body });
}

/** Scheme, host and port of an endpoint, or null when it is not a valid URL. A stored key is bound to it. */
export function originOf(endpoint: string): string | null {
  try {
    return new URL(endpoint).origin;
  } catch {
    return null;
  }
}

/** Endpoint actually used: Anthropic falls back to its public API when the field is empty. */
export function effectiveEndpoint(protocol: AiProtocol, endpoint: string): string {
  const e = endpoint.trim();
  return !e && protocol === "anthropic" ? ANTHROPIC_DEFAULT_ENDPOINT : e;
}

/** Error codes of the connection test that have their own message (adm.ai.test.errors.*). */
export const TEST_ERRORS = [
  "unauthorized",
  "not_found",
  "bad_request",
  "rate_limited",
  "provider_unavailable",
  "timeout",
  "network",
  "provider_refused",
  "max_tokens",
  "empty_answer",
  "invalid_answer",
] as const;
