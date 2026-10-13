import { ApiError, apiFetch } from "@/features/shell/lib/api";

/**
 * Ingestion zone client (KoBo connector, forms, ingestion log, geography). Request schemas: `ingestion.ts` of
 * `@mdp/shared`. Response shapes follow docs/design/06-administration.md section 3 until docs/api/ingestion.md exists.
 */

export interface ConnectorState {
  /** Set to "not_configured" by the API while no connection is defined; mapped to authStatus "unconfigured". */
  status?: "not_configured" | "configured";
  baseUrl: string | null;
  /** connected | error | disconnected | unconfigured, computed from the last successful call. */
  authStatus: "connected" | "error" | "disconnected" | "unconfigured";
  /** Last four characters only; the token is never returned (R-NF-10). */
  tokenLast4: string | null;
  restServiceActive: boolean;
  lastSubmissionAt: string | null;
  lastSuccessAt: string | null;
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
  lastSuccessAt: null,
  lastError: null,
  catchUpIntervalMin: 15,
  failureCount: 0,
  alertAfterFailures: 3,
  alertRecipients: [],
};

/** Display state of the connector: a missing configuration is "unconfigured", never an error. */
export function connectorStatus(c: ConnectorState): ConnectorState["authStatus"] {
  return c.status === "not_configured" ? "unconfigured" : c.authStatus;
}

export async function fetchConnector(signal?: AbortSignal): Promise<ConnectorState> {
  try {
    const c = await apiFetch<ConnectorState>("/connector", { zone: "ingestion", signal });
    return c.status === "not_configured" ? { ...NOT_CONFIGURED, ...c, authStatus: "unconfigured" } : c;
  } catch (e) {
    // Older servers answered an error while no connection existed.
    if (e instanceof ApiError && (e.status === 404 || /not_configured|unconfigured/i.test(e.code))) return NOT_CONFIGURED;
    throw e;
  }
}

export function updateConnector(body: ConnectorUpdate) {
  return apiFetch<ConnectorState>("/connector", { zone: "ingestion", method: "PUT", body });
}

export function testConnector() {
  return apiFetch<{ ok: boolean; message?: string; code?: string }>("/connector/test", { zone: "ingestion", method: "POST", body: {} });
}

export function runCatchUp(mode: "incremental" | "full" = "incremental") {
  return apiFetch<{ queued: boolean }>("/runs/catch-up", { zone: "ingestion", method: "POST", body: { mode } });
}

export interface FormVersion {
  number: number;
  at: string | null;
  state: "active" | "archived";
}

export interface FormRecord {
  id: string;
  assetUid: string;
  name: string;
  versions: FormVersion[];
  projectId: string | null;
  submissionCount: number;
  attachmentsPolicy: "reference" | "copy";
}

export function fetchForms(signal?: AbortSignal) {
  return apiFetch<{ items: FormRecord[] }>("/forms", { zone: "ingestion", signal });
}

export function refreshForms() {
  return apiFetch<{ discovered: number }>("/forms/discover", { zone: "ingestion", method: "POST", body: {} });
}

export function updateForm(id: string, body: { projectId?: string | null; attachmentsPolicy?: "reference" | "copy" }) {
  return apiFetch<FormRecord>(`/forms/${id}`, { zone: "ingestion", method: "PATCH", body });
}

export interface RunRecord {
  id: string;
  at: string;
  formName: string | null;
  source: string;
  result: "success" | "duplicate" | "failure" | "quarantined" | "ignored" | "alert";
  error: string | null;
  retryCount: number;
}

export function fetchRuns(failuresOnly: boolean, limit: number, offset: number, signal?: AbortSignal) {
  return apiFetch<{ items: RunRecord[]; total: number }>("/runs", {
    zone: "ingestion",
    query: { failuresOnly: failuresOnly ? "true" : undefined, limit, offset },
    signal,
  });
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
