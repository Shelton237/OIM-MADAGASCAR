#!/usr/bin/env node
// Blocking dependency audit (docs/runbooks/dependances-et-vulnerabilites.md).
// Reads the JSON written by `pnpm audit --prod --audit-level=high --json`, drops the advisories listed in the
// exceptions file (each with a reason and an expiry date), and exits 1 when a high or critical advisory remains,
// when an exception has expired, or when the audit output cannot be read. A summary goes to stdout and, in GitHub
// Actions, to the step summary.
// Usage: node scripts/audit-check.mjs <audit.json> <exceptions.json>
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const BLOCKING = new Set(["high", "critical"]);
const ID_PATTERN = /^(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}|\d+)$/;

/** Normalises the pnpm / npm audit JSON (legacy "advisories" map, or npm v7+ "vulnerabilities" map) into one list. */
export function readAdvisories(data) {
  const out = [];
  if (data && typeof data === "object" && data.advisories && typeof data.advisories === "object") {
    for (const a of Object.values(data.advisories)) {
      out.push({
        id: String(a.github_advisory_id ?? a.id ?? ""),
        numericId: a.id === undefined ? null : String(a.id),
        severity: String(a.severity ?? "").toLowerCase(),
        module: String(a.module_name ?? ""),
        title: String(a.title ?? ""),
        url: String(a.url ?? ""),
        patched: String(a.patched_versions ?? ""),
        paths: Array.isArray(a.findings) ? a.findings.flatMap((f) => (Array.isArray(f.paths) ? f.paths : [])).slice(0, 5) : [],
      });
    }
  } else if (data && typeof data === "object" && data.vulnerabilities && typeof data.vulnerabilities === "object") {
    for (const v of Object.values(data.vulnerabilities)) {
      for (const via of Array.isArray(v.via) ? v.via : []) {
        if (typeof via !== "object" || via === null) continue; // a string "via" is a transitive pointer, not an advisory
        const url = String(via.url ?? "");
        out.push({
          id: /GHSA-[a-z0-9-]+$/.exec(url)?.[0] ?? String(via.source ?? ""),
          numericId: via.source === undefined ? null : String(via.source),
          severity: String(via.severity ?? v.severity ?? "").toLowerCase(),
          module: String(via.name ?? v.name ?? ""),
          title: String(via.title ?? ""),
          url,
          patched: String(v.fixAvailable ? "fix available" : ""),
          paths: [],
        });
      }
    }
  }
  // One line per advisory, whatever the number of dependency paths.
  const seen = new Map();
  for (const a of out) if (!seen.has(a.id)) seen.set(a.id, a);
  return [...seen.values()];
}

/** Validates the exceptions file; throws on a malformed entry so a typo cannot silently exempt an advisory. */
export function readExceptions(data) {
  const list = Array.isArray(data?.exceptions) ? data.exceptions : null;
  if (!list) throw new Error('exceptions file must be { "exceptions": [...] }');
  return list.map((e, i) => {
    if (!e || typeof e !== "object") throw new Error(`exception #${i + 1}: not an object`);
    const { id, reason, expires } = e;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error(`exception #${i + 1}: "id" must be a GHSA id or a numeric advisory id`);
    if (typeof reason !== "string" || reason.trim().length < 10) throw new Error(`exception ${id}: "reason" must explain why (10 characters at least)`);
    if (typeof expires !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(`${expires}T00:00:00Z`))) {
      throw new Error(`exception ${id}: "expires" must be a date YYYY-MM-DD`);
    }
    return { id, reason: reason.trim(), expires, package: typeof e.package === "string" ? e.package : null };
  });
}

/**
 * Decides. `today` is a YYYY-MM-DD string (UTC). Returns the blocking advisories, the applied exceptions, the expired
 * ones, and exceptions that match nothing (reported so the file does not accumulate dead entries).
 */
export function evaluate(advisories, exceptions, today) {
  const byId = new Map();
  for (const e of exceptions) byId.set(e.id, e);
  const blocking = [];
  const excepted = [];
  const expired = [];
  const used = new Set();
  for (const a of advisories) {
    if (!BLOCKING.has(a.severity)) continue;
    const exception = byId.get(a.id) ?? (a.numericId ? byId.get(a.numericId) : undefined);
    if (!exception) {
      blocking.push(a);
      continue;
    }
    used.add(exception.id);
    if (exception.expires < today) expired.push({ advisory: a, exception });
    else excepted.push({ advisory: a, exception });
  }
  const unused = exceptions.filter((e) => !used.has(e.id));
  return { blocking, excepted, expired, unused, ok: blocking.length === 0 && expired.length === 0 };
}

export function formatReport(result, total) {
  const lines = [`### pnpm audit --prod --audit-level=high: ${result.ok ? "OK" : "BLOCKED"} (${total} advisories read)`];
  const row = (a) => `- **${a.severity}** ${a.id} ${a.module} — ${a.title}${a.patched ? ` (patched: ${a.patched})` : ""}${a.url ? ` ${a.url}` : ""}`;
  if (result.blocking.length) {
    lines.push("", "Not excepted (fix, or add a dated exception to security/audit-exceptions.json):");
    for (const a of result.blocking) lines.push(row(a));
  }
  if (result.expired.length) {
    lines.push("", "Expired exceptions:");
    for (const { advisory, exception } of result.expired) lines.push(`${row(advisory)} — expired ${exception.expires}: ${exception.reason}`);
  }
  if (result.excepted.length) {
    lines.push("", "Excepted until further notice:");
    for (const { advisory, exception } of result.excepted) lines.push(`${row(advisory)} — until ${exception.expires}: ${exception.reason}`);
  }
  if (result.unused.length) {
    lines.push("", "Exceptions matching no advisory any more (remove them):");
    for (const e of result.unused) lines.push(`- ${e.id} (${e.expires}): ${e.reason}`);
  }
  return lines.join("\n");
}

/** GitHub Actions workflow command (no-op elsewhere). Newlines are not allowed in the message. */
function annotate(level, title, message) {
  if (!process.env.GITHUB_ACTIONS) return;
  const clean = (v) => String(v).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  console.log(`::${level} title=${clean(title)}::${clean(message)}`);
}

function main(argv) {
  const [auditPath, exceptionsPath] = argv;
  if (!auditPath || !exceptionsPath) {
    console.error("usage: audit-check.mjs <audit.json> <exceptions.json>");
    return 2;
  }
  const rawAudit = readFileSync(auditPath, "utf8");
  let audit;
  try {
    audit = JSON.parse(rawAudit);
  } catch {
    const head = rawAudit.split("\n").slice(0, 20).join("\n");
    console.error("audit output is not JSON (registry unreachable or pnpm error). First lines:");
    console.error(head);
    annotate("error", "pnpm audit output is not JSON", head.slice(0, 400));
    return 1;
  }
  if (audit && typeof audit === "object" && audit.error) {
    const detail = JSON.stringify(audit.error).slice(0, 500);
    console.error(`pnpm audit reported an error: ${detail}`);
    annotate("error", "pnpm audit error", detail);
    return 1;
  }
  const advisories = readAdvisories(audit);
  const exceptions = readExceptions(JSON.parse(readFileSync(exceptionsPath, "utf8")));
  const today = new Date().toISOString().slice(0, 10);
  const result = evaluate(advisories, exceptions, today);
  const report = formatReport(result, advisories.length);
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  // One annotation per decision, readable from the check run even when the logs are not.
  for (const a of result.blocking) annotate("error", `audit: ${a.severity} ${a.id} ${a.module}`, `${a.title}${a.patched ? ` (patched: ${a.patched})` : ""} ${a.url} paths: ${a.paths.join(", ")}`);
  for (const { advisory, exception } of result.expired) annotate("error", `audit: exception expired ${exception.expires}`, `${advisory.id} ${advisory.module}: ${exception.reason}`);
  for (const { advisory, exception } of result.excepted) annotate("warning", `audit: excepted until ${exception.expires}`, `${advisory.severity} ${advisory.id} ${advisory.module}: ${exception.reason}`);
  for (const e of result.unused) annotate("notice", "audit: exception matches no advisory", `${e.id}: remove it from security/audit-exceptions.json`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
