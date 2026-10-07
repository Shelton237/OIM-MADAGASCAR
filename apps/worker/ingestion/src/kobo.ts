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

export type KoboErrorCode = "unauthorized" | "not_found" | "rate_limited" | "server_error" | "network" | "bad_response" | "not_configured";

export class KoboError extends Error {
  constructor(
    readonly code: KoboErrorCode,
    message: string,
    readonly status?: number,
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
  timeoutMs?: number;
  pageSize?: number;
}

export class KoboClient {
  private readonly base: URL;
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly pageSize: number;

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
    this.doFetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.pageSize = opts.pageSize ?? 500;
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

  private async getJson<T>(url: URL): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(url, {
        headers: { authorization: `Token ${this.token}`, accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new KoboError("network", `KoBo unreachable: ${(err as Error).name === "TimeoutError" ? "timeout" : (err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new KoboError("unauthorized", "KoBo rejected the token", res.status);
    if (res.status === 404) throw new KoboError("not_found", "Not found on the KoBo server", 404);
    if (res.status === 429) throw new KoboError("rate_limited", "KoBo rate limit reached", 429);
    if (res.status >= 500) throw new KoboError("server_error", `KoBo server error (${res.status})`, res.status);
    if (!res.ok) throw new KoboError("bad_response", `Unexpected KoBo status ${res.status}`, res.status);
    try {
      return (await res.json()) as T;
    } catch {
      throw new KoboError("bad_response", "KoBo returned invalid JSON", res.status);
    }
  }

  /** Cheap authenticated call used by "test connection". */
  async testConnection(): Promise<{ ok: true }> {
    await this.getJson<unknown>(this.url("api/v2/assets/?format=json&limit=1"));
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
