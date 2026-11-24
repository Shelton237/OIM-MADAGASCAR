import { z } from "zod";
import { OutboundRefusedError } from "@mdp/db";
import { assertOutboundUrl } from "../../urls";
import type { ExportConnector, ExportKey, MappingIssue, SendContext, SendResult } from "./types";

/**
 * DHIS2 connector (R-DH-1..4). Aggregate values go through the data value set endpoint
 * (POST /api/dataValueSets). The import strategy CREATE_AND_UPDATE makes a re-send of the same period an update of the
 * same (dataElement, orgUnit, period, options) keys: no duplicates. Nothing assumes a particular instance: URL,
 * version and credentials are configuration (open question Q11).
 */

/** DHIS2 identifier (UID): 11 characters, a letter first, then letters or digits (audit AUD-05, P-OFF-03). */
export const DHIS2_UID_PATTERN = /^[A-Za-z][A-Za-z0-9]{10}$/;
export const isDhis2Uid = (value: unknown): value is string => typeof value === "string" && DHIS2_UID_PATTERN.test(value);
/** The only extra dimensions a DHIS2 data value carries (audit AUD-06, P-OFF-04). */
export const DHIS2_OPTION_KEYS = ["categoryOptionCombo", "attributeOptionCombo"] as const;
export const DEFAULT_MAX_VALUES_PER_REQUEST = 5000;
const UID_MESSAGE = "Invalid DHIS2 identifier: 11 characters, starting with a letter, letters and digits only";

export const dhis2ConfigSchema = z.object({
  baseUrl: z.url().max(500),
  /** "basic": username + secret as password. "token": secret is a personal access token. */
  authType: z.enum(["basic", "token"]).default("basic"),
  username: z.string().max(200).optional(),
  /**
   * Only CREATE_AND_UPDATE (audit AUD-10, P-OFF-15): after a timeout DHIS2 may have applied the import, and only this
   * strategy makes the retry harmless (identical values are ignored). DELETE is used internally by the retraction.
   */
  importStrategy: z
    .literal("CREATE_AND_UPDATE", { error: "Only the CREATE_AND_UPDATE import strategy is allowed (a retried send must stay harmless)" })
    .default("CREATE_AND_UPDATE"),
  periodType: z.enum(["daily", "weekly", "monthly", "quarterly", "yearly"]).default("weekly"),
  /** Optional data set to attach the values to. */
  dataSet: z.string().regex(DHIS2_UID_PATTERN, UID_MESSAGE).optional(),
  timeoutSeconds: z.number().int().min(5).max(300).default(60),
  /** Larger sends are split into several requests of at most this many values; the summaries are added up (AUD-10). */
  maxValuesPerRequest: z.number().int().min(1).max(50_000).default(DEFAULT_MAX_VALUES_PER_REQUEST),
  /**
   * Values previously sent for a period that the platform no longer has (lot reopened, record deleted or corrected,
   * cell now suppressed) are deleted from DHIS2 by the next full export of that period (importStrategy=DELETE).
   * Off unless chosen explicitly (audit AUD-01): remote deletion waits for the deletion policy (EXT-08). A stored
   * configuration keeps the value it was saved with (the API always stores the parsed configuration, field included).
   */
  retractRemoved: z.boolean().default(false),
  /** Reference of the decision authorising remote deletion (EXT-08); without it, a pending deletion blocks a live send. */
  retractDecisionRef: z.string().trim().min(1).max(200).optional(),
  /** Kind of instance (mapping template "mode"): identifiers prefixed FICT go only to a "fictitious" target (P-OFF-20). */
  instance: z.enum(["fictitious", "laboratory", "national"]).optional(),
}).superRefine((c, ctx) => {
  // AUD-13: "Basic base64(':secret')" is never sent; basic authentication needs a user name.
  if (c.authType === "basic" && !c.username?.trim()) {
    ctx.addIssue({ code: "custom", path: ["username"], message: "A user name is required with basic authentication" });
  }
});
export type Dhis2Config = z.infer<typeof dhis2ConfigSchema>;

export interface Dhis2DataValue {
  dataElement: string;
  orgUnit: string;
  period: string;
  value: string;
  categoryOptionCombo?: string;
  attributeOptionCombo?: string;
}

function authHeader(c: Dhis2Config, secret: string | null): Record<string, string> {
  if (!secret) return {};
  if (c.authType === "token") return { authorization: `ApiToken ${secret}` };
  return { authorization: `Basic ${Buffer.from(`${c.username ?? ""}:${secret}`).toString("base64")}` };
}

/** Where DHIS2 sends an unauthenticated client (2.3x security pages, 2.41+ login app). */
const LOGIN_LOCATION = /(dhis-web-commons\/security|dhis-web-login|login\.action|\/login(\/|$|\?|#))/i;

/**
 * Redirects are never followed with the credentials (ADR-0022): the final URL must be configured. A redirect to the
 * login page means the credentials were not accepted (AUD-14), not that the URL is wrong.
 */
function redirectError(res: Response): string {
  const location = res.headers.get("location") ?? "";
  if (LOGIN_LOCATION.test(location)) return "Authentication refused by DHIS2 (redirected to its login page): check the user name and the password or token";
  return `DHIS2 answered with a redirect (HTTP ${res.status}): configure the final URL of the instance`;
}

const endpoint = (c: Dhis2Config, path: string) => `${assertOutboundUrl(c.baseUrl, "DHIS2 URL").toString().replace(/\/+$/, "")}${path}`;

interface ImportSummaryLike {
  status?: string;
  importCount?: { imported?: number; updated?: number; ignored?: number; deleted?: number };
  conflicts?: unknown[];
  description?: string;
  response?: ImportSummaryLike;
  message?: string;
}

/** Reads both the legacy flat summary and the 2.38+ envelope ({ response: { importCount, conflicts } }). */
export function parseImportSummary(body: unknown): { counts: NonNullable<SendResult["counts"]>; conflicts: unknown[]; status: string; message: string } {
  const root = (body ?? {}) as ImportSummaryLike;
  const s: ImportSummaryLike = root.response && (root.response.importCount || root.response.conflicts) ? root.response : root;
  const c = s.importCount ?? {};
  return {
    counts: { imported: c.imported ?? 0, updated: c.updated ?? 0, ignored: c.ignored ?? 0, deleted: c.deleted ?? 0 },
    conflicts: s.conflicts ?? [],
    status: String(s.status ?? root.status ?? "UNKNOWN").toUpperCase(),
    message: String(root.message ?? s.description ?? ""),
  };
}

/** Statuses of a fully applied import: ImportSummary "SUCCESS" (all versions) or WebMessage "OK" (2.38+ envelope). */
const SUCCESS_STATUSES = new Set(["SUCCESS", "OK"]);

/**
 * Reads the DHIS2 answer strictly (audit DH-01): a transmission is successful only when DHIS2 says so explicitly AND
 * every value sent is accounted for in the import counts. An unknown or missing status, a WARNING, a conflict or a
 * count that does not add up is never reported as a success.
 */
export function interpretImport(status: number, body: unknown, sent: number): SendResult {
  const parsed = parseImportSummary(body);
  const summary = { httpStatus: status, status: parsed.status, counts: parsed.counts, conflicts: parsed.conflicts, message: parsed.message, expected: sent };
  const base = { retryable: false, summary, counts: parsed.counts, conflicts: parsed.conflicts.length };
  if (status >= 400 && status !== 409) return { ...base, ok: false, error: `DHIS2 rejected the request (${status})` };
  if (parsed.status === "ERROR" || status === 409) {
    return { ...base, ok: false, error: parsed.conflicts.length ? `${parsed.conflicts.length} conflict(s) reported by DHIS2` : "Import failed" };
  }
  if (parsed.conflicts.length) return { ...base, ok: false, error: `${parsed.conflicts.length} conflict(s) reported by DHIS2` };
  if (!SUCCESS_STATUSES.has(parsed.status)) return { ...base, ok: false, error: `Import not confirmed by DHIS2 (status ${parsed.status})` };
  const c = parsed.counts;
  const accounted = c.imported + c.updated + c.ignored + c.deleted;
  if (accounted !== sent) return { ...base, ok: false, error: `Import counts do not match: ${sent} value(s) sent, ${accounted} accounted for by DHIS2` };
  return { ...base, ok: true };
}

function toDataValue(p: ExportKey, value: string): Dhis2DataValue {
  return {
    dataElement: p.element,
    orgUnit: p.unit,
    period: p.period,
    value,
    ...(p.options.categoryOptionCombo ? { categoryOptionCombo: p.options.categoryOptionCombo } : {}),
    ...(p.options.attributeOptionCombo ? { attributeOptionCombo: p.options.attributeOptionCombo } : {}),
  };
}

/** Data elements and combos of mappings: DHIS2 UIDs, and no option outside categoryOptionCombo / attributeOptionCombo. */
export function dhis2MappingIssues(mappings: { targetElement: string; targetOptions?: Record<string, string> }[]): MappingIssue[] {
  const issues: MappingIssue[] = [];
  mappings.forEach((m, index) => {
    if (!isDhis2Uid(m.targetElement)) issues.push({ index, field: "targetElement", value: m.targetElement, code: "invalid_uid", message: UID_MESSAGE });
    for (const [key, value] of Object.entries(m.targetOptions ?? {})) {
      if (!(DHIS2_OPTION_KEYS as readonly string[]).includes(key)) {
        issues.push({ index, field: `targetOptions.${key}`, value: key, code: "unknown_option", message: `Unknown mapping option "${key}": only ${DHIS2_OPTION_KEYS.join(" and ")} are allowed` });
      } else if (!isDhis2Uid(value)) {
        issues.push({ index, field: `targetOptions.${key}`, value, code: "invalid_uid", message: UID_MESSAGE });
      }
    }
  });
  return issues;
}

/** Organisation units of unit mappings: DHIS2 UIDs. */
export function dhis2UnitIssues(units: { unitCode: string; targetUnit: string }[]): MappingIssue[] {
  return units.flatMap((u, index): MappingIssue[] => (isDhis2Uid(u.targetUnit) ? [] : [{ index, field: "targetUnit", value: u.targetUnit, code: "invalid_uid", message: UID_MESSAGE }]));
}

export const dhis2Connector: ExportConnector<Dhis2Config> = {
  kind: "dhis2",
  configSchema: dhis2ConfigSchema,
  periodType: (c) => c.periodType,
  checkMappings: dhis2MappingIssues,
  checkUnitMappings: dhis2UnitIssues,

  buildPayload(points) {
    return { dataValues: points.map((p) => toDataValue(p, String(p.value))) };
  },

  async send(payload, ctx: SendContext<Dhis2Config>): Promise<SendResult> {
    return postInRequests((payload as { dataValues: Dhis2DataValue[] }).dataValues, ctx, "CREATE_AND_UPDATE");
  },

  buildRetraction(points, config) {
    if (!config.retractRemoved) return null;
    // Identity of each value only: DHIS2 deletes by (dataElement, orgUnit, period, options); the value is not read.
    return { dataValues: points.map((p) => toDataValue(p, "")) };
  },

  async retract(payload, ctx: SendContext<Dhis2Config>): Promise<SendResult> {
    return postInRequests((payload as { dataValues: Dhis2DataValue[] }).dataValues, ctx, "DELETE");
  },

  async testConnection(ctx) {
    try {
      const res = await ctx.fetch(endpoint(ctx.config, "/api/system/info"), {
        headers: { accept: "application/json", ...authHeader(ctx.config, ctx.secret) },
        signal: AbortSignal.timeout(ctx.config.timeoutSeconds * 1000),
        redirect: "manual",
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, detail: redirectError(res) };
      }
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      const info = (await res.json()) as { version?: string };
      return { ok: true, detail: `DHIS2 ${info.version ?? "(unknown version)"}` };
    } catch (err) {
      if (err instanceof OutboundRefusedError) return { ok: false, detail: err.message };
      return { ok: false, detail: `Network error: ${(err as Error).name}` };
    }
  },
};

type Strategy = "CREATE_AND_UPDATE" | "DELETE";

/** Consecutive slices of at most `size` values, in order. */
export function splitValues<T>(values: T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += step) out.push(values.slice(i, i + step));
  return out;
}

/** A request whose failure makes the next ones pointless: transport, credentials, redirect, rejected request. */
function stopsTheSend(r: SendResult): boolean {
  if (r.ok) return false;
  const http = (r.summary as { httpStatus?: number } | null)?.httpStatus;
  return r.retryable || !r.counts || (http !== undefined && http >= 400 && http !== 409);
}

/**
 * One result for a send split into several requests (AUD-10). Counts and conflicts are added up; the send succeeds
 * only if every request was made and succeeded. Requests stop at the first transport, credential or rejected-request
 * failure (retryable as a whole: with CREATE_AND_UPDATE the values already applied are ignored the next time); an
 * import answered with conflicts does not stop the following requests, as DHIS2 would have imported the rest of a
 * single request.
 */
export function aggregateResults(results: SendResult[], sizes: number[]): SendResult {
  const total = sizes.reduce((a, b) => a + b, 0);
  const withCounts = results.filter((r) => r.counts);
  const counts = withCounts.length
    ? withCounts.reduce(
        (acc, r) => ({ imported: acc.imported + r.counts!.imported, updated: acc.updated + r.counts!.updated, ignored: acc.ignored + r.counts!.ignored, deleted: acc.deleted + r.counts!.deleted }),
        { imported: 0, updated: 0, ignored: 0, deleted: 0 },
      )
    : undefined;
  const conflictList = results.flatMap((r) => ((r.summary as { conflicts?: unknown[] } | null)?.conflicts ?? []));
  const complete = results.length === sizes.length;
  const ok = complete && results.every((r) => r.ok);
  const failedAt = results.findIndex((r) => !r.ok);
  const last = results.at(-1);
  const requests = results.map((r, i) => {
    const sum = (r.summary ?? {}) as { httpStatus?: number; status?: string };
    return { index: i + 1, sent: sizes[i]!, ok: r.ok, httpStatus: sum.httpStatus ?? null, status: sum.status ?? null, counts: r.counts ?? null, conflicts: r.conflicts ?? 0, error: r.error ?? null };
  });
  const failed = failedAt >= 0 ? results[failedAt]! : null;
  const status = ok ? "SUCCESS" : ((failed?.summary as { status?: string } | null)?.status ?? "ERROR");
  return {
    ok,
    retryable: !ok && Boolean(last && !last.ok && last.retryable),
    summary: { status, counts: counts ?? null, conflicts: conflictList, expected: total, requests },
    ...(counts ? { counts } : {}),
    conflicts: results.reduce((n, r) => n + (r.conflicts ?? 0), 0),
    ...(failed ? { error: `Request ${failedAt + 1} of ${sizes.length}: ${failed.error ?? "failed"}${complete ? "" : ` (${sizes.length - results.length} request(s) not sent)`}` } : {}),
  };
}

/** Sends the values in requests of at most `maxValuesPerRequest`, one after the other. */
async function postInRequests(values: Dhis2DataValue[], ctx: SendContext<Dhis2Config>, strategy: Strategy): Promise<SendResult> {
  const slices = splitValues(values, ctx.config.maxValuesPerRequest);
  if (slices.length <= 1) return postDataValues({ dataValues: values }, ctx, strategy);
  const results: SendResult[] = [];
  for (const slice of slices) {
    const r = await postDataValues({ dataValues: slice }, ctx, strategy);
    results.push(r);
    if (stopsTheSend(r)) break;
  }
  return aggregateResults(results, slices.map((x) => x.length));
}

/** POST /api/dataValueSets with the given import strategy (CREATE_AND_UPDATE or DELETE). */
async function postDataValues(payload: { dataValues: Dhis2DataValue[] }, ctx: SendContext<Dhis2Config>, strategy: Strategy): Promise<SendResult> {
  const c = ctx.config;
  const qs = new URLSearchParams({ importStrategy: strategy, dryRun: String(ctx.dryRun), async: "false" });
  if (c.dataSet) qs.set("dataSet", c.dataSet);
  let res: Response;
  try {
    res = await ctx.fetch(endpoint(c, `/api/dataValueSets?${qs}`), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...authHeader(c, ctx.secret) },
      // The data set goes in the body as well, as the DHIS2 data value set format documents it for JSON (the query
      // parameter is the CSV form, kept for compatibility): DHIS2 then checks that data set's periods and assignments.
      body: JSON.stringify(c.dataSet ? { dataSet: c.dataSet, ...payload } : payload),
      signal: AbortSignal.timeout(c.timeoutSeconds * 1000),
      redirect: "manual",
    });
  } catch (err) {
    if (err instanceof OutboundRefusedError) return { ok: false, retryable: false, summary: null, error: err.message };
    return { ok: false, retryable: true, summary: null, error: `Network error: ${(err as Error).name}` };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, retryable: false, summary: { httpStatus: res.status }, error: redirectError(res) };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non JSON body */
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, retryable: false, summary: { httpStatus: res.status }, error: "DHIS2 refused the credentials" };
  }
  if (res.status === 429 || res.status >= 500) {
    return { ok: false, retryable: true, summary: { httpStatus: res.status }, error: `DHIS2 temporarily unavailable (${res.status})` };
  }
  return interpretImport(res.status, body, payload.dataValues.length);
}