/**
 * Content Security Policy (ADR-0026). Pure functions, shared by the proxy (which sets the headers on every page) and by
 * the violation report route; no Next.js import so they can be unit-tested.
 *
 * Enforced policy: scripts need the per-request nonce (`'strict-dynamic'` lets the nonced Next.js bootstrap load its
 * chunks), everything else is same-origin. Styles keep `'unsafe-inline'` because React renders `style` attributes
 * server-side and MapLibre / ECharts write inline styles; a stricter report-only policy without it keeps measuring how
 * far we are from removing it. Map tiles, fonts and boundaries are self-hosted (R-MP-9, R-CT-5), so no remote origin.
 */

export const CSP_REPORT_PATH = "/api/core/csp-report";
/** Name used in `Reporting-Endpoints` and in the `report-to` directive. */
export const CSP_REPORT_GROUP = "csp";
/** Request header carrying the nonce to server components that render their own `<Script nonce>`. */
export const NONCE_HEADER = "x-nonce";

export interface CspOptions {
  nonce: string;
  /** `CSP_REPORT_ONLY=true`: the enforced policy is sent as report-only (observation mode after an incident). */
  reportOnly?: boolean;
  /** Development server only: Next.js dev tooling evaluates source maps. Never true in production. */
  allowEval?: boolean;
  /** Where violation reports go (relative path, same origin). */
  reportPath?: string;
}

interface PolicyShape {
  nonce: string;
  allowEval: boolean;
  /** Strict variant (report-only): no inline styles. */
  strict: boolean;
  reportPath: string;
}

function policy({ nonce, allowEval, strict, reportPath }: PolicyShape): string {
  const script = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(allowEval ? ["'unsafe-eval'"] : [])];
  const style = strict ? ["'self'", `'nonce-${nonce}'`] : ["'self'", "'unsafe-inline'"];
  return [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    `style-src ${style.join(" ")}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    // MapLibre GL runs its tile parser in workers created from blob: URLs.
    "worker-src 'self' blob:",
    "child-src blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${reportPath}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join("; ");
}

export interface CspHeaders {
  "content-security-policy"?: string;
  "content-security-policy-report-only": string;
  "reporting-endpoints": string;
}

/**
 * Headers for one page response. In normal mode: the enforced policy plus a stricter report-only one (no inline styles).
 * In report-only mode (`CSP_REPORT_ONLY=true`): only the enforced policy's text, as report-only, so that an incident
 * can be observed without a redeploy. Next.js reads the nonce from either header to tag its own inline scripts.
 */
export function buildCspHeaders(opts: CspOptions): CspHeaders {
  const reportPath = opts.reportPath ?? CSP_REPORT_PATH;
  const allowEval = opts.allowEval ?? false;
  const enforced = policy({ nonce: opts.nonce, allowEval, strict: false, reportPath });
  const headers: CspHeaders = {
    "content-security-policy-report-only": opts.reportOnly ? enforced : policy({ nonce: opts.nonce, allowEval: false, strict: true, reportPath }),
    "reporting-endpoints": `${CSP_REPORT_GROUP}="${reportPath}"`,
  };
  if (!opts.reportOnly) headers["content-security-policy"] = enforced;
  return headers;
}

/** 128 random bits, base64: what the CSP specification recommends for a nonce. Web Crypto works in every Next runtime. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// ---------------------------------------------------------------------------------------------------------------------
// Violation reports

/** What is kept from a report: enough to locate the violation, never a query string, a body or a full policy. */
export interface CspViolationSummary {
  directive: string;
  blocked: string;
  document: string;
  source: string | null;
  line: number | null;
  disposition: "enforce" | "report";
}

export const MAX_REPORTS_PER_REQUEST = 20;
const FIELD_MAX = 200;

/** Origin + path only: query strings and fragments may carry tokens or personal data. */
function stripUrl(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) return value.slice(0, FIELD_MAX); // "inline", "eval", "data", ...
  try {
    const u = new URL(value);
    return `${u.origin === "null" ? u.protocol : u.origin}${u.pathname}`.slice(0, FIELD_MAX);
  } catch {
    return value.split(/[?#]/)[0]!.slice(0, FIELD_MAX);
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value.slice(0, FIELD_MAX) : "";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function summarise(body: Record<string, unknown>): CspViolationSummary | null {
  const directive = str(body["effective-directive"] ?? body.effectiveDirective ?? body["violated-directive"] ?? body.violatedDirective);
  if (!directive) return null;
  const disposition = (body.disposition === "report" ? "report" : "enforce") as CspViolationSummary["disposition"];
  return {
    directive,
    blocked: stripUrl(body["blocked-uri"] ?? body.blockedURL ?? body.blockedURI),
    document: stripUrl(body["document-uri"] ?? body.documentURL ?? body.documentURI),
    source: stripUrl(body["source-file"] ?? body.sourceFile) || null,
    line: num(body["line-number"] ?? body.lineNumber),
    disposition,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Parses either report format: `application/csp-report` (`report-uri`, one `{ "csp-report": {...} }`) or
 * `application/reports+json` (Reporting API, an array of `{ type: "csp-violation", body: {...} }`). Anything else, or a
 * report without a directive, is ignored. At most MAX_REPORTS_PER_REQUEST entries are read.
 */
export function parseCspReports(raw: unknown): CspViolationSummary[] {
  const out: CspViolationSummary[] = [];
  const push = (body: unknown) => {
    if (out.length >= MAX_REPORTS_PER_REQUEST || !isRecord(body)) return;
    const s = summarise(body);
    if (s) out.push(s);
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (isRecord(entry) && (entry.type === undefined || entry.type === "csp-violation")) push(entry.body);
    }
  } else if (isRecord(raw)) {
    if (isRecord(raw["csp-report"])) push(raw["csp-report"]);
    else if (isRecord(raw.body)) push(raw.body);
    else push(raw);
  }
  return out;
}
