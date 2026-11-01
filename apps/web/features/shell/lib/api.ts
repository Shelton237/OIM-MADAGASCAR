/** Minimal client for the core HTTP API (docs/api/users.md). The server stays the authority on every decision. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Seconds, from the Retry-After header of a 429 response. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The request did not complete within its time limit (answer and body included). */
export class TimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Request timed out after ${timeoutMs} ms`);
    this.name = "TimeoutError";
  }
}

/** The server could not be reached: the browser is offline, or the connection failed before any answer. */
export class NetworkError extends Error {
  constructor(
    readonly offline: boolean,
    readonly underlying?: unknown,
  ) {
    super(offline ? "The browser is offline" : "The server cannot be reached");
    this.name = "NetworkError";
  }
}

export type AuthEvent = "expired" | "password_change" | "mfa_required" | "mfa_enrolment_required";
type AuthHandler = (event: AuthEvent) => void;

let authHandler: AuthHandler | null = null;

/** Registered once by the session provider; called when the API says the session is gone or must be renewed. */
export function setAuthHandler(handler: AuthHandler | null): void {
  authHandler = handler;
}

/** Base paths of the HTTP API zones (docs/api/*.md). Core is the default. */
export const ZONES = {
  core: "/api/core",
  ingestion: "/api/ingestion",
  analytics: "/api/analytics",
  integrations: "/api/integrations",
  geo: "/api/geo",
} as const;
export type Zone = keyof typeof ZONES;

function absolute(path: string, query?: Record<string, string | number | undefined | null>, zone: Zone = "core"): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
  const url = new URL(`${ZONES[zone]}${path}`, origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export function apiUrl(path: string, query?: Record<string, string | number | undefined | null>, zone: Zone = "core"): string {
  const url = new URL(absolute(path, query, zone));
  return `${url.pathname}${url.search}`;
}

// ---- Time limit and connection errors ---------------------------------------------------------------------------

/** Default limit of a read (GET): a request stuck on a poor connection ends in an error the user can retry. */
export const DEFAULT_READ_TIMEOUT_MS = 20_000;
/** Default limit of a write: server-side work (imports, AI drafting, batching runs) legitimately takes longer. */
export const DEFAULT_WRITE_TIMEOUT_MS = 120_000;

/** Default limit for an HTTP method (see RequestOptions.timeoutMs). */
export function defaultTimeout(method: string | undefined): number {
  return !method || method === "GET" ? DEFAULT_READ_TIMEOUT_MS : DEFAULT_WRITE_TIMEOUT_MS;
}

export function isTimeoutError(error: unknown): error is TimeoutError {
  return error instanceof TimeoutError;
}

export function isNetworkError(error: unknown): error is NetworkError {
  return error instanceof NetworkError;
}

/** Key under `shell.net` explaining a connection failure (time limit, offline, unreachable); null for other errors. */
export function connectionErrorKey(error: unknown): "timeout" | "offline" | "unreachable" | null {
  if (error instanceof TimeoutError) return "timeout";
  if (error instanceof NetworkError) return error.offline ? "offline" : "unreachable";
  return null;
}

function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Signal aborted as soon as one of the inputs is: AbortSignal.any where available, a manual relay otherwise. */
export function anySignal(signals: readonly (AbortSignal | undefined)[]): { signal: AbortSignal; dispose: () => void } {
  const list = signals.filter((s): s is AbortSignal => Boolean(s));
  const native = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof native === "function") {
    try {
      return { signal: native.call(AbortSignal, list), dispose: () => undefined };
    } catch {
      // Signals from another realm (some test environments): use the relay below.
    }
  }
  const controller = new AbortController();
  const cleanups: (() => void)[] = [];
  for (const s of list) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    const relay = () => controller.abort(s.reason);
    s.addEventListener("abort", relay, { once: true });
    cleanups.push(() => s.removeEventListener("abort", relay));
  }
  return { signal: controller.signal, dispose: () => cleanups.forEach((c) => c()) };
}

export interface TimedFetchOptions {
  /** Caller's signal (query cancellation, unmount). Its abort is rethrown unchanged, never reported as a timeout. */
  signal?: AbortSignal;
  /** Milliseconds; `false` or 0 disables the limit (long uploads). Defaults to the read limit. */
  timeoutMs?: number | false;
}

/**
 * fetch() with a time limit and explicit connection errors: TimeoutError when the limit is reached (reading the body
 * included, through `read`), NetworkError when the browser is offline or the connection fails. ApiError and other
 * errors thrown by `read` pass through unchanged.
 */
export async function timedFetch<T>(url: string, init: RequestInit, options: TimedFetchOptions, read: (res: Response) => Promise<T>): Promise<T> {
  const limit = options.timeoutMs === false ? 0 : (options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS);
  if (options.signal?.aborted) throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
  if (browserOffline()) throw new NetworkError(true);
  const timer = new AbortController();
  let timedOut = false;
  const handle =
    limit > 0
      ? setTimeout(() => {
          timedOut = true;
          timer.abort(new TimeoutError(limit));
        }, limit)
      : null;
  const combined = anySignal([options.signal, limit > 0 ? timer.signal : undefined]);
  try {
    const res = await fetch(url, { ...init, signal: combined.signal });
    return await read(res);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (timedOut) throw new TimeoutError(limit);
    // fetch() rejects with a TypeError when no answer arrives (DNS, refused, dropped connection, offline).
    if (error instanceof TypeError) throw new NetworkError(browserOffline(), error);
    throw error;
  } finally {
    if (handle !== null) clearTimeout(handle);
    combined.dispose();
  }
}

/** Reads an error answer into an ApiError (conventions of docs/api/users.md). */
export async function readApiError(res: Response): Promise<ApiError> {
  let code = "http_error";
  let message = res.statusText || "Request failed";
  let details: unknown;
  try {
    const payload = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (payload.error) {
      code = payload.error.code ?? code;
      message = payload.error.message ?? message;
      details = payload.error.details;
    }
  } catch {
    // Non-JSON error body: keep the generic values.
  }
  const retryHeader = Number(res.headers.get("retry-after"));
  const retryAfter = Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : undefined;
  return new ApiError(res.status, code, message, details, retryAfter);
}

// ---- Core client ------------------------------------------------------------------------------------------------

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  signal?: AbortSignal;
  /** API zone; defaults to core. */
  zone?: Zone;
  /**
   * Time limit in milliseconds: 20 s for reads, 120 s for writes by default; `false` disables it (long uploads).
   * Reaching it throws a TimeoutError.
   */
  timeoutMs?: number | false;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const method = options.method ?? "GET";
  return timedFetch(
    absolute(path, options.query, options.zone),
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
      if (error.code === "unauthenticated") authHandler?.("expired");
      else if (error.code === "password_change_required") authHandler?.("password_change");
      else if (error.code === "mfa_required") authHandler?.("mfa_required");
      else if (error.code === "mfa_enrolment_required") authHandler?.("mfa_enrolment_required");
      throw error;
    },
  );
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}
