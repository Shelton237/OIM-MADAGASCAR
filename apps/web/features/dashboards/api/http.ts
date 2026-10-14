import { defaultTimeout, readApiError, timedFetch } from "@/features/shell/lib/api";
import { loginUrl } from "@/features/shell/auth/SessionProvider";

export type Query = Record<string, string | number | boolean | undefined | null>;

export function buildUrl(path: string, query?: Query): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
  const url = new URL(path, origin);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  return `${url.pathname}${url.search}`;
}

export interface FetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** Time limit in milliseconds (20 s for reads, 120 s for writes by default); `false` disables it. */
  timeoutMs?: number | false;
}

/**
 * JSON client for the analytics, geo and ingestion APIs. Errors use the shared ApiError (conventions of
 * docs/api/users.md); a stuck request ends in a TimeoutError and a lost connection in a NetworkError.
 */
export async function fetchJson<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const method = options.method ?? "GET";
  return timedFetch(
    buildUrl(path, options.query),
    {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "same-origin",
      cache: "no-store",
    },
    { signal: options.signal, timeoutMs: options.timeoutMs ?? defaultTimeout(method) },
    async (res) => {
      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      const error = await readApiError(res);
      if (error.code === "unauthenticated" && typeof window !== "undefined") window.location.assign(loginUrl("expired"));
      throw error;
    },
  );
}
