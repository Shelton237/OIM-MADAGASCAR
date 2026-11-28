import type { NormalisationConfig } from "@mdp/shared";
import { ApiError, apiFetch, apiUrl } from "@/features/shell/lib/api";
import type { Tone } from "@/features/shell/ui/Tags";

/**
 * Ingestion zone client (KoBo connector, forms, ingestion log, geography). Request schemas: `ingestion.ts` of
 * `@mdp/shared`. Response shapes: docs/api/ingestion.md (server: apps/worker/ingestion/src/connector.ts and admin.ts).
 */

/** Stored outcome of the last check, server vocabulary (`kobo_connectors.auth_status`). */
export type AuthStatus = "unconfigured" | "ok" | "error" | "unauthorized";

export interface ConnectorState {
  /** Server summary: not_configured | untested | ok | error | unauthorized (absent on older servers). */
  status?: "not_configured" | "untested" | "ok" | "error" | "unauthorized";
  baseUrl: string | null;
  authStatus: AuthStatus;
  /** True when a real (non placeholder) token is available, from the database or the environment. */
  tokenSet?: boolean;
  /** Last four characters only; the token is never returned (R-NF-10). */
  tokenLast4: string | null;
  webhookSecretSet?: boolean;
  /** "database" once a secret was generated here; the environment secret is then refused. */
  webhookSecretSource?: "database" | "environment" | "none";
  webhookSecretLast4?: string | null;
  /** Absolute receiver URL from APP_BASE_URL; the console falls back to the browser origin. */
  webhookUrl?: string | null;
  restServiceActive: boolean;
  lastWebhookAt?: string | null;
  lastSubmissionAt: string | null;
  lastCatchupAt?: string | null;
  /** Time of the last test or catch-up that updated the status. */
  lastCheckedAt?: string | null;
  lastError: string | null;
  catchUpIntervalMin: number;
  failureCount: number;
  alertAfterFailures: number;
  alertRecipients: string[];
}

export interface ConnectorUpdate {
  baseUrl?: string;
  token?: string;
  catchUpIntervalMin?: number;
  alertAfterFailures?: number;
  alertRecipients?: string[];
}

const NOT_CONFIGURED: ConnectorState = {
  status: "not_configured",
  baseUrl: null,
  authStatus: "unconfigured",
  tokenLast4: null,
  restServiceActive: false,
  lastSubmissionAt: null,
  lastError: null,
  catchUpIntervalMin: 15,
  failureCount: 0,
  alertAfterFailures: 3,
  alertRecipients: [],
};

/**
 * Display state of the connector:
 * - unconfigured: no server URL or no token (neutral, never an error);
 * - untested: URL and token saved, never verified ("À tester"): the Test button is the next step;
 * - ok / unauthorized / error: outcome of the last test or catch-up.
 */
export type ConnectorDisplayStatus = "unconfigured" | "untested" | "ok" | "unauthorized" | "error";

export const CONNECTOR_TONE: Record<ConnectorDisplayStatus, Tone> = {
  unconfigured: "neutral",
  untested: "info",
  ok: "success",
  unauthorized: "danger",
  error: "danger",
};

/** True when a URL and a token exist, so that "Test connection" can be run. */
export function canTestConnector(c: ConnectorState): boolean {
  return !!c.baseUrl && (c.tokenSet ?? !!c.tokenLast4);
}

export function connectorStatus(c: ConnectorState): ConnectorDisplayStatus {
  if (c.status === "not_configured" || !canTestConnector(c)) return "unconfigured";
  if (c.status === "untested" || c.authStatus === "unconfigured") return "untested";
  return c.authStatus;
}

export async function fetchConnector(signal?: AbortSignal): Promise<ConnectorState> {
  try {
    const c = await apiFetch<ConnectorState>("/connector", { zone: "ingestion", signal });
    return { ...NOT_CONFIGURED, ...c };
  } catch (e) {
    // Older servers answered an error while no connection existed.
    if (e instanceof ApiError && (e.status === 404 || /not_configured|unconfigured/i.test(e.code))) return NOT_CONFIGURED;
    throw e;
  }
}

export function updateConnector(body: ConnectorUpdate) {
  return apiFetch<ConnectorState>("/connector", { zone: "ingestion", method: "PUT", body });
}

export interface ConnectionTestResult {
  ok: boolean;
  status: AuthStatus;
  code?: string;
  message?: string;
}

export function testConnector() {
  return apiFetch<ConnectionTestResult>("/connector/test", { zone: "ingestion", method: "POST", body: {} });
}

/** New webhook secret, returned once (only its hash is kept). Never cache it. */
export function rotateWebhookSecret() {
  return apiFetch<{ secret: string; last4: string }>("/connector/webhook-secret", { zone: "ingestion", method: "POST", body: {} });
}

/** Receiver URL for one form: the asset uid in the query identifies the form (payload `_xform_id_string` otherwise). */
export function webhookEndpoint(c: Pick<ConnectorState, "webhookUrl">, assetUid: string): string {
  const base = c.webhookUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/api/ingestion/webhook`;
  return `${base}?asset=${encodeURIComponent(assetUid)}`;
}

/** Custom HTTP header KoBo REST Services must send (webhook.ts). */
export const WEBHOOK_HEADER = "x-mdp-webhook-secret";

export function runCatchUp(mode: "incremental" | "full" = "incremental") {
  return apiFetch<{ queued: boolean }>("/runs/catch-up", { zone: "ingestion", method: "POST", body: { mode } });
}

// ---- Forms ----------------------------------------------------------------------------------------------------

export interface FormVersion {
  id: string;
  number: number;
  koboVersionId: string;
  status: "active" | "archived";
  fieldCount: number;
  deployedAt: string | null;
  createdAt: string;
  submissionCount: number;
}

/**
 * Normalisation settings of a form. `excludeFields` (question paths dropped before storage, R-NF-15) is declared here
 * as optional until the shared schema carries it; the server ignores it until then.
 */
export type FormNormalisation = NormalisationConfig & { excludeFields?: string[] };

export interface FormRecord {
  id: string;
  assetUid: string;
  name: string;
  koboStatus?: string;
  versions: FormVersion[];
  projectId: string | null;
  submissionCount: number;
  attachmentsPolicy: "reference" | "copy";
  normalisation?: FormNormalisation;
  currentVersionId?: string | null;
  lastSubmissionAt?: string | null;
  lastCatchupAt?: string | null;
  consecutiveFailures?: number;
  lastError?: string | null;
  /** `kobo`: discovered through the API; `xlsform`: imported from a file before the KoBo account existed (ADR-0023). */
  source?: "kobo" | "xlsform";
  /** Imported from an XLSForm and not yet attached to a KoBo project: schema from the file, no webhook nor catch-up. */
  offline?: boolean;
  xlsformIdString?: string | null;
  attachedAt?: string | null;
}

export function fetchForms(signal?: AbortSignal) {
  return apiFetch<{ items: FormRecord[] }>("/forms", { zone: "ingestion", signal });
}

export function refreshForms() {
  return apiFetch<{ total: number; created: number; updated: number }>("/forms/discover", { zone: "ingestion", method: "POST", body: {} });
}

/** One choice list the file does not carry in full (filled from an attached file or kept elsewhere in KoBo). */
export interface ChoiceListIssue {
  listName: string;
  reason: "placeholder" | "external" | "missing";
  source?: string;
  questions: string[];
}

/** Outcome of `POST /forms/import-xlsform` (docs/api/ingestion.md, "XLSForm import"). */
export interface XlsformImportResult {
  form: { id: string; assetUid: string; name: string; created: boolean; offline: boolean };
  idString: string;
  version: { id: string; number: number; koboVersionId: string; created: boolean; fieldCount: number };
  languages: string[];
  choiceListIssues: ChoiceListIssue[];
  warnings: string[];
  preset: { key: string; label: { fr: string; en: string }; applied: boolean; unresolved: string[] } | null;
}

/** Uploads an XLSForm (.xlsx): creates an offline form, or adds a version to the form bearing the same id_string. */
export async function importXlsform(file: File): Promise<XlsformImportResult> {
  const body = new FormData();
  body.append("file", file);
  // Absolute URL: the same request then works in the browser and under Node (tests), which rejects relative URLs.
  const url = new URL(apiUrl("/forms/import-xlsform", undefined, "ingestion"), typeof window !== "undefined" ? window.location.origin : "http://localhost");
  const res = await fetch(url, { method: "POST", body, credentials: "same-origin", cache: "no-store" });
  const payload = (await res.json().catch(() => null)) as (XlsformImportResult & { error?: { code?: string; message?: string; details?: unknown } }) | null;
  if (!res.ok) throw new ApiError(res.status, payload?.error?.code ?? "http_error", payload?.error?.message ?? res.statusText, payload?.error?.details);
  return payload as XlsformImportResult;
}

export interface FormUpdate {
  projectId?: string | null;
  attachmentsPolicy?: "reference" | "copy";
  normalisation?: FormNormalisation;
}

export function updateForm(id: string, body: FormUpdate) {
  return apiFetch<FormRecord>(`/forms/${id}`, { zone: "ingestion", method: "PATCH", body });
}

export interface CatalogField {
  path: string;
  dataTypes: string[];
  typeConflict: boolean;
  versions: number[];
  /** Label per language code ("fr", "en", "default", or the KoBo translation name). */
  label: Record<string, string> | null;
  inCurrentVersion: boolean;
}

/** Fields merged across every version of the form (needs a schema synchronisation first). */
export function fetchCatalog(id: string, signal?: AbortSignal) {
  return apiFetch<{ items: CatalogField[] }>(`/forms/${id}/catalog`, { zone: "ingestion", signal });
}

export interface SchemaSyncResult {
  versionId: string;
  versionNumber: number;
  koboVersionId: string;
  created: boolean;
}

export function syncFormSchema(id: string) {
  return apiFetch<SchemaSyncResult>(`/forms/${id}/sync-schema`, { zone: "ingestion", method: "POST", body: {} });
}

export function reprocessForm(id: string) {
  return apiFetch<{ queued: boolean; jobId: string | null }>(`/forms/${id}/reprocess`, { zone: "ingestion", method: "POST", body: {} });
}

export function catchUpForm(id: string, mode: "incremental" | "full") {
  return apiFetch<{ queued: boolean; jobId: string | null }>(`/forms/${id}/catchup`, { zone: "ingestion", method: "POST", body: { mode } });
}

/** Label of a question in the UI language, falling back to the default label, any label, then the path. */
export function fieldLabel(label: Record<string, string> | null | undefined, locale: string, fallback: string): string {
  if (!label) return fallback;
  const lang = locale.slice(0, 2).toLowerCase();
  const exact = label[lang] ?? Object.entries(label).find(([k]) => k.toLowerCase().startsWith(lang))?.[1];
  return exact ?? label.default ?? Object.values(label).find(Boolean) ?? fallback;
}

/** `{ path: message }` from a 422 answer; paths are relative to `prefix` (e.g. "normalisation"). */
export function validationIssues(error: unknown, prefix: string): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== "validation_failed" || !Array.isArray(error.details)) return {};
  const out: Record<string, string> = {};
  for (const issue of error.details as { path?: unknown; message?: unknown }[]) {
    if (!Array.isArray(issue.path)) continue;
    const parts = issue.path.map(String);
    const key = parts[0] === prefix ? parts.slice(1).join(".") : parts.join(".");
    if (typeof issue.message === "string") out[key] = issue.message;
  }
  return out;
}

// ---- Ingestion log --------------------------------------------------------------------------------------------

export interface RunRecord {
  id: string;
  at: string;
  formId?: string | null;
  /** Form name (server field `form`). */
  form: string | null;
  source: string;
  result: "success" | "duplicate" | "failure" | "quarantined" | "ignored" | "alert";
  error: string | null;
  errorCode?: string | null;
  retryCount: number;
}

export function fetchRuns(failuresOnly: boolean, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: RunRecord[]; total: number }>("/runs", {
    zone: "ingestion",
    query: { failuresOnly: failuresOnly ? "true" : undefined, limit, offset },
    signal,
  });
}

/** Journal of one form (same route, filtered by the server). */
export function fetchFormRuns(formId: string, limit: number, signal?: AbortSignal) {
  return apiFetch<{ items: RunRecord[]; total: number }>("/runs", { zone: "ingestion", query: { formId, limit, offset: 0 }, signal });
}

/** Indicator reading a form and the views that show it (GET /api/analytics/form-usage, docs/api/analytics.md). */
export interface FormUsageIndicator {
  id: string;
  code: string;
  name: string;
  kind: "count" | "sum" | "ratio" | "breakdown";
  formOnly: boolean;
  fields: string[];
  views: { dashboards: { id: string; name: string; isDefault: boolean }[]; map: boolean; sitePages: string[]; thresholds: number };
}

export function fetchFormUsage(projectId: string, assetUid: string, signal?: AbortSignal) {
  return apiFetch<{ indicators: FormUsageIndicator[] }>("/form-usage", { zone: "analytics", query: { projectId, formId: assetUid }, signal });
}

// ---- Geography ------------------------------------------------------------------------------------------------

export interface UnitRecord {
  id: string;
  level: "region" | "district" | "commune";
  name: string;
  parentName?: string | null;
  nationalCode: string | null;
  iomCode: string | null;
  dhis2OrgUnitId: string | null;
  aliases?: string[];
  status: "active" | "retired";
}

export function fetchUnits(params: { q?: string; level?: string; limit: number; offset: number }, signal?: AbortSignal) {
  return apiFetch<{ items: UnitRecord[]; total: number; boundary?: { source: string; vintage: string } | null }>("/units", {
    zone: "ingestion",
    query: params,
    signal,
  });
}

export function searchUnits(q: string, signal?: AbortSignal) {
  return apiFetch<{ items: UnitRecord[] }>("/units/search", { zone: "ingestion", query: { q, limit: 8 }, signal });
}

export interface QuarantineItem {
  id: string;
  label: string;
  occurrences: number;
  projectId?: string | null;
  status: "open" | "resolved";
  resolvedUnitName?: string | null;
  /** Only the first open items carry ranked suggestions (worker quarantine.ts); absent on the rest. */
  suggestions?: { unitId: string; name: string; score?: number }[];
}

export function fetchQuarantine(status: "open" | "resolved" | "all", signal?: AbortSignal) {
  return apiFetch<{ items: QuarantineItem[]; total: number }>("/quarantine", { zone: "ingestion", query: { status, limit: 200 }, signal });
}

export function resolveQuarantine(id: string, body: { unitId: string; createAlias: boolean }) {
  return apiFetch<{ reintegrated: number }>(`/quarantine/${id}/resolve`, { zone: "ingestion", method: "POST", body });
}
