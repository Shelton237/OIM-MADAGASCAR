import { randomUUID } from "node:crypto";
import { getServerEnv } from "@mdp/shared";
import { getDb, hitRateLimit, ServiceError } from "@mdp/db";
import { clientIp, errorResponse, readBodyLimited } from "@mdp/db/http";
// Relative path on purpose: this route is also imported by the worker test suite (CLAUDE.md §4.10).
import { MAX_REPORTS_PER_REQUEST, parseCspReports } from "../../../../../features/shell/csp";

export const dynamic = "force-dynamic";

/** Browsers send reports as small JSON documents; anything bigger is not a report. */
const MAX_REPORT_BYTES = 16 * 1024;
const ACCEPTED_TYPES = ["application/csp-report", "application/reports+json", "application/json"];
const noContent = (requestId: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 204, headers: { "cache-control": "no-store", "x-request-id": requestId, ...headers } });

/**
 * Receiver for Content-Security-Policy violation reports (`report-uri` / `report-to`, ADR-0026). Posted by browsers,
 * so: no session and no CSRF check (the `route()` wrapper is deliberately not used), per-address rate limit, body
 * bounded in bytes, and only a summary is written to the logs (directive, blocked origin + path, page path, source
 * file, line): never the full report, the policy text or a query string. Always answers 204 to the browser.
 */
export async function POST(req: Request): Promise<Response> {
  const requestId = req.headers.get("x-request-id")?.slice(0, 64) || randomUUID();
  try {
    const env = getServerEnv();
    const ip = clientIp(req) ?? "unknown";
    const rl = await hitRateLimit(getDb(), `csp-report:${ip}`, env.CSP_REPORT_RATE_LIMIT_MAX, 60);
    if (!rl.allowed) throw new ServiceError("rate_limited", "Too many reports", undefined, { "retry-after": String(rl.retryAfterSeconds) });

    const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!ACCEPTED_TYPES.includes(type)) return noContent(requestId);

    let raw: unknown;
    try {
      raw = await (await readBodyLimited(req, MAX_REPORT_BYTES)).json();
    } catch (err) {
      if (err instanceof ServiceError) return new Response(null, { status: 413, headers: { "cache-control": "no-store", "x-request-id": requestId } });
      return noContent(requestId); // not JSON: ignored, nothing to learn from it
    }
    const reports = parseCspReports(raw).slice(0, MAX_REPORTS_PER_REQUEST);
    for (const r of reports) {
      console.warn(JSON.stringify({ level: "warn", msg: "csp_violation", requestId, ...r }));
    }
    return noContent(requestId);
  } catch (err) {
    return errorResponse(err, requestId);
  }
}
