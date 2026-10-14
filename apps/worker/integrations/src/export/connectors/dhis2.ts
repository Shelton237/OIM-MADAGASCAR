import { z } from "zod";
import { OutboundRefusedError } from "@mdp/db";
import { assertOutboundUrl } from "../../urls";
import type { ExportConnector, SendContext, SendResult } from "./types";

/**
 * DHIS2 connector (R-DH-1..4). Aggregate values go through the data value set endpoint
 * (POST /api/dataValueSets). The import strategy CREATE_AND_UPDATE makes a re-send of the same period an update of the
 * same (dataElement, orgUnit, period, options) keys: no duplicates. Nothing assumes a particular instance: URL,
 * version and credentials are configuration (open question Q11).
 */

export const dhis2ConfigSchema = z.object({
  baseUrl: z.url().max(500),
  /** "basic": username + secret as password. "token": secret is a personal access token. */
  authType: z.enum(["basic", "token"]).default("basic"),
  username: z.string().max(200).optional(),
  importStrategy: z.enum(["CREATE_AND_UPDATE", "CREATE", "UPDATE"]).default("CREATE_AND_UPDATE"),
  periodType: z.enum(["daily", "weekly", "monthly", "quarterly", "yearly"]).default("weekly"),
  /** Optional data set to attach the values to. */
  dataSet: z.string().max(100).optional(),
  timeoutSeconds: z.number().int().min(5).max(300).default(60),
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

/** Redirects are never followed with the credentials (ADR-0022): the final URL must be configured. */
function redirectError(status: number): string {
  return `DHIS2 answered with a redirect (HTTP ${status}): configure the final URL of the instance`;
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

export const dhis2Connector: ExportConnector<Dhis2Config> = {
  kind: "dhis2",
  configSchema: dhis2ConfigSchema,
  periodType: (c) => c.periodType,

  buildPayload(points) {
    const dataValues: Dhis2DataValue[] = points.map((p) => ({
      dataElement: p.element,
      orgUnit: p.unit,
      period: p.period,
      value: String(p.value),
      ...(p.options.categoryOptionCombo ? { categoryOptionCombo: p.options.categoryOptionCombo } : {}),
      ...(p.options.attributeOptionCombo ? { attributeOptionCombo: p.options.attributeOptionCombo } : {}),
    }));
    return { dataValues };
  },

  async send(payload, ctx: SendContext<Dhis2Config>): Promise<SendResult> {
    const c = ctx.config;
    const qs = new URLSearchParams({ importStrategy: c.importStrategy, dryRun: String(ctx.dryRun), async: "false" });
    if (c.dataSet) qs.set("dataSet", c.dataSet);
    let res: Response;
    try {
      res = await ctx.fetch(endpoint(c, `/api/dataValueSets?${qs}`), {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...authHeader(c, ctx.secret) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(c.timeoutSeconds * 1000),
        redirect: "manual",
      });
    } catch (err) {
      if (err instanceof OutboundRefusedError) return { ok: false, retryable: false, summary: null, error: err.message };
      return { ok: false, retryable: true, summary: null, error: `Network error: ${(err as Error).name}` };
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, retryable: false, summary: { httpStatus: res.status }, error: redirectError(res.status) };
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
    const parsed = parseImportSummary(body);
    const summary = { httpStatus: res.status, status: parsed.status, counts: parsed.counts, conflicts: parsed.conflicts, message: parsed.message };
    if (res.status >= 400 && res.status !== 409) {
      return { ok: false, retryable: false, summary, counts: parsed.counts, conflicts: parsed.conflicts.length, error: `DHIS2 rejected the request (${res.status})` };
    }
    const failed = parsed.status === "ERROR" || res.status === 409;
    return {
      ok: !failed && parsed.conflicts.length === 0,
      retryable: false,
      summary,
      counts: parsed.counts,
      conflicts: parsed.conflicts.length,
      ...(failed || parsed.conflicts.length ? { error: parsed.conflicts.length ? `${parsed.conflicts.length} conflict(s) reported by DHIS2` : "Import failed" } : {}),
    };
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
        return { ok: false, detail: redirectError(res.status) };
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
