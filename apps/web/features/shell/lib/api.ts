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

export type AuthEvent = "expired" | "password_change";
type AuthHandler = (event: AuthEvent) => void;

let authHandler: AuthHandler | null = null;

/** Registered once by the session provider; called when the API says the session is gone or must be renewed. */
export function setAuthHandler(handler: AuthHandler | null): void {
  authHandler = handler;
}

const BASE = "/api/core";

function absolute(path: string, query?: Record<string, string | number | undefined | null>): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
  const url = new URL(`${BASE}${path}`, origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export function apiUrl(path: string, query?: Record<string, string | number | undefined | null>): string {
  const url = new URL(absolute(path, query));
  return `${url.pathname}${url.search}`;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  signal?: AbortSignal;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(absolute(path, options.query), {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: "same-origin",
    cache: "no-store",
    signal: options.signal,
  });

  if (res.ok) {
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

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
  const error = new ApiError(res.status, code, message, details, retryAfter);

  if (code === "unauthenticated") authHandler?.("expired");
  else if (code === "password_change_required") authHandler?.("password_change");
  throw error;
}

export function isApiError(error: unknown, code?: string): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}
