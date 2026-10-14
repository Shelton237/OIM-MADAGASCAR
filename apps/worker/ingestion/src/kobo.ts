import { assertOutboundUrl, createGuardedFetch, OutboundRefusedError } from "@mdp/db";

/**
 * KoboToolbox v2 client (R-KB-1, R-KB-2, R-KB-3, R-KB-8). The server URL and the token are constructor arguments read
 * from configuration; nothing is hard-coded, so kf.kobotoolbox.org, eu.kobotoolbox.org or a self-hosted instance work.
 */

export interface KoboAsset {
  uid: string;
  name: string;
  asset_type?: string;
  has_deployment?: boolean;
  deployment_status?: string;
  deployment__active?: boolean;
  deployment__submission_count?: number;
  version_id?: string;
  deployed_version_id?: string | null;
  date_modified?: string;
  content?: KoboContent;
  [key: string]: unknown;
}

export interface KoboContent {
  survey?: KoboRow[];
  choices?: KoboChoice[];
  settings?: Record<string, unknown> | Record<string, unknown>[];
  translations?: (string | null)[];
  [key: string]: unknown;
}
export interface KoboRow {
  type: string;
  name?: string;
  $autoname?: string;
  $xpath?: string;
  label?: string | (string | null)[];
  required?: boolean | string;
  select_from_list_name?: string;
  [key: string]: unknown;
}
export interface KoboChoice {
  list_name: string;
  name: string;
  label?: string | (string | null)[];
  [key: string]: unknown;
}

export interface KoboAssetVersion {
  uid: string;
  content_hash?: string;
  date_deployed?: string;
  date_modified?: string;
  content?: KoboContent;
}

export type KoboSubmission = Record<string, unknown>;

/**
 * `unauthorized` (HTTP 401) concerns the token itself: every call will fail until it is replaced.
 * `forbidden` (HTTP 403) concerns one resource: the token is valid but has no permission on that asset (for example a
 * form that was not shared with the service account). Callers treat it as a per-form error, not a connector outage.
 */
export type KoboErrorCode =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "server_error"
  | "network"
  | "bad_response"
  | "not_configured"
  /** Refused by the outbound guard (private address, redirect, plain http): a configuration problem (ADR-0022). */
  | "refused";

export class KoboError extends Error {
  constructor(
    readonly code: KoboErrorCode,
    message: string,
    readonly status?: number,
    /** Delay requested by KoBo (Retry-After) when it exceeded what the client is willing to wait in-request. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "KoboError";
  }
  /** Worth retrying later (outage, throttling) as opposed to a permanent misconfiguration. */
  get retriable(): boolean {
    return this.code === "rate_limited" || this.code === "server_error" || this.code === "network";
  }
}

interface Page<T> {
  count?: number;
  next?: string | null;
  results?: T[];
}

export interface KoboClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
  /** Per attempt. */
  timeoutMs?: number;
  pageSize?: number;
  /** In-request retries after a 429 or 503 that carries a Retry-After header (default 2). */
  maxRetries?: number;
  /** Longest Retry-After honoured in-request (default 60 s); a longer one fails at once with `retryAfterMs` set. */
  maxRetryAfterMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;

/** Retry-After as delta-seconds or HTTP date, in milliseconds; null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** 403 bodies that mean "no valid credentials" rather than "no permission on this resource". */
const TOKEN_REFUSED = /invalid token|token (?:has )?expired|authentication credentials were not provided|not authenticated|user inactive/i;

const defaultSleep =(ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class KoboClient {
  private readonly base: URL;
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly pageSize: number;
  private readonly maxRetries: number;
  private readonly maxRetryAfterMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: KoboClientOptions) {
    let base: URL;
    try {
      base = new URL(opts.baseUrl);
    } catch {
      throw new KoboError("not_configured", "Invalid KoBo server URL");
    }
    if (base.protocol !== "https:" && base.protocol !== "http:") throw new KoboError("not_configured", "Invalid KoBo server URL");
    if (!opts.token) throw new KoboError("not_configured", "KoBo token is missing");
    this.base = base;
    this.token = opts.token;
    // Default: the host is resolved and must be public (or allow-listed), and redirects are never followed.
    this.doFetch = opts.fetch ?? (createGuardedFetch({ label: "KoBo server URL" }) as typeof fetch);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.pageSize = opts.pageSize ?? 500;
    this.maxRetries = Math.max(0, opts.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.maxRetryAfterMs = Math.max(0, opts.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS);
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private url(pathAndQuery: string): URL {
    return new URL(pathAndQuery.replace(/^\//, ""), this.base.href.endsWith("/") ? this.base.href : `${this.base.href}/`);
  }

  /** Follows `next` links only when they stay on the configured server: the token is never sent elsewhere. */
  private sameServer(u: string): URL {
    const url = new URL(u, this.base);
    if (url.origin !== this.base.origin) throw new KoboError("bad_response", "Pagination link points to another server");
    return url;
  }

  /**
   * One GET with the token. A 429 or 503 carrying a Retry-After within `maxRetryAfterMs` is retried in-request, at most
   * `maxRetries` times; without that header the error is raised at once and the scheduled catch-up (with its own
   * back-off) tries again later. Each attempt has its own timeout.
   */
  private async getJson<T>(url: URL, retries: number = this.maxRetries): Promise<T> {
    try {
      // Checked at each call rather than in the constructor, so a stored URL that became invalid surfaces as a connector error.
      assertOutboundUrl(url, "KoBo server URL");
    } catch (err) {
      throw new KoboError("refused", (err as Error).message);
    }
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.doFetch(url, {
          headers: { authorization: `Token ${this.token}`, accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: "manual",
        });
      } catch (err) {
        if (err instanceof OutboundRefusedError) throw new KoboError("refused", err.message);
        throw new KoboError("network", `KoBo unreachable: ${(err as Error).name === "TimeoutError" ? "timeout" : (err as Error).message}`);
      }
      if (res.status >= 300 && res.status < 400) {
        // The token is never sent after a redirect: the final server URL must be configured.
        await res.body?.cancel().catch(() => undefined);
        throw new KoboError("refused", `KoBo answered with a redirect (HTTP ${res.status}): configure the final server URL`, res.status);
      }
      if (res.status === 429 || res.status === 503) {
        const wait = parseRetryAfter(res.headers.get("retry-after"));
        const code = res.status === 429 ? "rate_limited" : "server_error";
        const message = res.status === 429 ? "KoBo rate limit reached" : "KoBo server error (503)";
        if (wait !== null && wait <= this.maxRetryAfterMs && attempt < retries) {
          await res.body?.cancel().catch(() => undefined);
          await this.sleep(wait);
          continue;
        }
        throw new KoboError(code, message, res.status, wait ?? undefined);
      }
      if (res.status === 401) throw new KoboError("unauthorized", "KoBo rejected the token", 401);
      if (res.status === 403) {
        // Depending on the authentication class order, Django REST Framework answers 403 (not 401) to a bad token,
        // with a detail such as "Invalid token." or "Authentication credentials were not provided.": token-level.
        if (TOKEN_REFUSED.test(await res.text().catch(() => ""))) throw new KoboError("unauthorized", "KoBo rejected the token", 403);
        throw new KoboError("forbidden", "The token has no permission on this KoBo resource", 403);
      }
      if (res.status === 404) throw new KoboError("not_found", "Not found on the KoBo server", 404);
      if (res.status >= 500) throw new KoboError("server_error", `KoBo server error (${res.status})`, res.status);
      if (!res.ok) throw new KoboError("bad_response", `Unexpected KoBo status ${res.status}`, res.status);
      try {
        return (await res.json()) as T;
      } catch {
        throw new KoboError("bad_response", "KoBo returned invalid JSON", res.status);
      }
    }
  }

  /** Cheap authenticated call used by "test connection". Interactive: no in-request retry, the answer must be quick. */
  async testConnection(): Promise<{ ok: true }> {
    await this.getJson<unknown>(this.url("api/v2/assets/?format=json&limit=1"), 0);
    return { ok: true };
  }

  /** Every survey asset visible to the token (R-KB-1). */
  async listAssets(): Promise<KoboAsset[]> {
    const out: KoboAsset[] = [];
    let url: URL | null = this.url(`api/v2/assets/?format=json&asset_type=survey&limit=${this.pageSize}`);
    for (let guard = 0; url && guard < 1000; guard++) {
      const page: Page<KoboAsset> = await this.getJson<Page<KoboAsset>>(url);
      out.push(...(page.results ?? []));
      url = page.next ? this.sameServer(page.next) : null;
    }
    return out;
  }

  /** Asset detail including its content (survey, choices, translations) (R-KB-2). */
  getAsset(uid: string): Promise<KoboAsset> {
    return this.getJson<KoboAsset>(this.url(`api/v2/assets/${encodeURIComponent(uid)}/?format=json`));
  }

  /** Definition of one deployed version, identified by the `__version__` found in submissions (R-KB-4). */
  getAssetVersion(uid: string, versionUid: string): Promise<KoboAssetVersion> {
    return this.getJson<KoboAssetVersion>(
      this.url(`api/v2/assets/${encodeURIComponent(uid)}/versions/${encodeURIComponent(versionUid)}/?format=json`),
    );
  }

  /** Pages of submissions, oldest first. `since` keeps only submissions received strictly after that instant. */
  async *submissionPages(uid: string, opts: { since?: Date | null } = {}): AsyncGenerator<KoboSubmission[]> {
    const q = new URLSearchParams({ format: "json", limit: String(this.pageSize), sort: JSON.stringify({ _submission_time: 1 }) });
    if (opts.since) q.set("query", JSON.stringify({ _submission_time: { $gt: opts.since.toISOString() } }));
    let url: URL | null = this.url(`api/v2/assets/${encodeURIComponent(uid)}/data/?${q.toString()}`);
    for (let guard = 0; url && guard < 100_000; guard++) {
      const page: Page<KoboSubmission> = await this.getJson<Page<KoboSubmission>>(url);
      const results = page.results ?? [];
      if (results.length) yield results;
      url = page.next ? this.sameServer(page.next) : null;
    }
  }
}
