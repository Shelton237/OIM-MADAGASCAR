import { ApiError } from "@/features/shell/lib/api";

type Translate = (key: string) => string;

const KNOWN = [
  "conflict",
  "last_administrator",
  "forbidden",
  "not_found",
  "validation_failed",
  "weak_password",
  "rate_limited",
  "unauthenticated",
] as const;

/**
 * Maps an API error to a translated message under `adm.errors`. The server stays the authority; this only explains.
 * A time limit or a lost connection (TimeoutError, NetworkError) reads as "server unreachable".
 */
export function adminErrorMessage(t: Translate, error: unknown): string {
  if (error instanceof ApiError && (KNOWN as readonly string[]).includes(error.code)) return t(error.code);
  if (error instanceof ApiError) return t("generic");
  return t("network");
}

/**
 * Field-level issues of a `validation_failed` answer (`details: [{ path, message }]`, see `@mdp/db/http`), keyed by
 * dotted path: `["rule", "days"]` becomes `rule.days`. A leading `prefix` segment is removed (`normalisation` for the
 * form mapping body). Any other error, or details of another shape, gives an empty object.
 */
export function adminFieldErrors(error: unknown, prefix?: string): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== "validation_failed" || !Array.isArray(error.details)) return {};
  const out: Record<string, string> = {};
  for (const issue of error.details as { path?: unknown; message?: unknown }[]) {
    if (!issue || !Array.isArray(issue.path) || typeof issue.message !== "string") continue;
    const parts = issue.path.map(String);
    const key = prefix && parts[0] === prefix ? parts.slice(1).join(".") : parts.join(".");
    // The first issue of a field is usually the most telling one.
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

/** True when `path` is `key` itself or lies under it (`recipients.0.address` under `recipients`). */
export function pathMatches(path: string, key: string): boolean {
  return path === key || path.startsWith(`${key}.`);
}

/** Message of the first issue matching one of `keys` (in order), or null. */
export function issueFor(issues: Record<string, string>, keys: readonly string[]): { path: string; message: string } | null {
  for (const key of keys) {
    const hit = Object.entries(issues).find(([path]) => pathMatches(path, key));
    if (hit) return { path: hit[0], message: hit[1] };
  }
  return null;
}

/** Issues no control claims (shown as a list under the form error so that nothing the server said is lost). */
export function unclaimedIssues(issues: Record<string, string>, claimed: readonly string[]): [string, string][] {
  return Object.entries(issues).filter(([path]) => !claimed.some((key) => pathMatches(path, key)));
}
