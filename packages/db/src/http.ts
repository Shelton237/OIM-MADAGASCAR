import { randomUUID } from "node:crypto";
import { ZodError, type ZodType } from "zod";
import { can, getServerEnv, type Action, type ProjectRef } from "@mdp/shared";
import { authenticateSession, type AuthenticatedSession } from "./auth";
import { getDb, type Db } from "./client";
import type { RequestContext, SessionUser } from "./context";
import { ServiceError } from "./errors";

/**
 * HTTP helpers shared by every route handler (all agents). They only use Web standard Request / Response,
 * so they work in Next.js route handlers and in tests.
 *
 *   export const GET = route(async ({ req, db, params }) => {
 *     const auth = await requireSession(req, db);
 *     requirePermission(auth.user, "data:read", project);   // R-NF-11, server-side
 *     return json({ ... });
 *   });
 */

export const SESSION_COOKIE = "mdp_session";
/** "Remember this device" cookie of the second factor (ADR-0028): opaque token, stored hashed in trusted_devices. */
export const DEVICE_COOKIE = "mdp_device";
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function clientIp(req: Request): string | null {
  const hops = getServerEnv().TRUSTED_PROXY_HOPS;
  if (hops === 0) return null;
  const parts = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // The Nth entry from the right is the one appended by our own proxy chain; entries to its left are client-controlled.
  return parts[parts.length - hops] ?? parts[0] ?? null;
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function sessionCookie(token: string, expires: Date): string {
  const secure = getServerEnv().APP_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = getServerEnv().APP_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/** Long-lived, only read by POST /auth/login; its path is restricted to the login route so no other page receives it. */
export function deviceCookie(token: string, expires: Date): string {
  const secure = getServerEnv().APP_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${DEVICE_COOKIE}=${encodeURIComponent(token)}; Path=/api/core/auth; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure}`;
}

export function clearDeviceCookie(): string {
  const secure = getServerEnv().APP_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${DEVICE_COOKIE}=; Path=/api/core/auth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/** CSRF defence for cookie sessions (R-NF-12): SameSite=Lax plus an Origin / Fetch-Metadata check on mutating requests. */
export function assertSameOrigin(req: Request): void {
  if (!MUTATING.has(req.method)) return;
  const allowed = new Set<string>([new URL(getServerEnv().APP_BASE_URL).origin, new URL(req.url).origin]);
  const origin = req.headers.get("origin");
  if (origin) {
    if (!allowed.has(origin)) throw new ServiceError("forbidden", "Cross-origin request rejected");
    return;
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new ServiceError("forbidden", "Cross-origin request rejected");
}

export interface RouteArgs<P> {
  req: Request;
  db: Db;
  params: P;
  requestId: string;
}

type RouteContext<P> = { params: Promise<P> };

/** Wraps a handler: request id, CSRF check, uniform JSON errors, no internal detail leaked on 500. */
export function route<P = Record<string, string>>(
  fn: (args: RouteArgs<P>) => Promise<Response>,
): (req: Request, ctx?: RouteContext<P>) => Promise<Response> {
  return async (req, ctx) => {
    const requestId = req.headers.get("x-request-id")?.slice(0, 64) || randomUUID();
    try {
      assertSameOrigin(req);
      const res = await fn({ req, db: getDb(), params: await (ctx?.params ?? Promise.resolve({} as P)), requestId });
      res.headers.set("x-request-id", requestId);
      return res;
    } catch (err) {
      return errorResponse(err, requestId);
    }
  };
}

export function errorResponse(err: unknown, requestId: string): Response {
  let res: Response;
  if (err instanceof ServiceError) {
    res = json(
      { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } },
      { status: err.status, headers: err.headers },
    );
  } else if (err instanceof ZodError) {
    res = json(
      { error: { code: "validation_failed", message: "Invalid input", details: err.issues.map((i) => ({ path: i.path, message: i.message })) } },
      { status: 422 },
    );
  } else {
    console.error(JSON.stringify({ level: "error", msg: "unhandled", requestId, err: err instanceof Error ? err.message : String(err) }));
    res = json({ error: { code: "internal", message: "Internal error" } }, { status: 500 });
  }
  res.headers.set("x-request-id", requestId);
  return res;
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ServiceError("bad_request", "Body must be valid JSON");
  }
  return schema.parse(raw);
}

/** Like parseBody, but an empty body is treated as `{}` (all fields optional). */
export async function parseOptionalBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  const text = await req.text();
  if (!text.trim()) return schema.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ServiceError("bad_request", "Body must be valid JSON");
  }
  return schema.parse(raw);
}

/**
 * Reads the body as a stream and stops as soon as more than `maxBytes` arrived (a missing or false Content-Length
 * cannot make the server buffer more). Returns a Request with the same URL, method and headers whose body is the bytes
 * read, so that `formData()` / `json()` can be called on it. Too large: 422 `validation_failed` "File too large".
 */
export async function readBodyLimited(req: Request, maxBytes: number): Promise<Request> {
  const tooLarge = () => new ServiceError("validation_failed", "File too large", { maxBytes });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.byteLength;
  }
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return new Request(req.url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
}

export function parseQuery<T>(req: Request, schema: ZodType<T>): T {
  return schema.parse(Object.fromEntries(new URL(req.url).searchParams));
}

export interface RequireSessionOptions {
  /** Allow a session whose password must be changed (only the change-password flow needs this). */
  allowPasswordChangePending?: boolean;
  /** Allow a session whose second factor is not verified yet (the verification route itself, logout, me). */
  allowMfaPending?: boolean;
  /** Allow a user whose role requires a factor after the grace period (the enrolment routes themselves). */
  allowMfaEnrolmentPending?: boolean;
}

/** Resolves the cookie session or throws 401/403. Every protected handler starts with this. */
export async function requireSession(req: Request, db: Db, opts: RequireSessionOptions = {}): Promise<AuthenticatedSession> {
  const token = readCookie(req, SESSION_COOKIE);
  const session = token ? await authenticateSession(db, token) : null;
  if (!session) throw new ServiceError("unauthenticated", "Authentication required");
  if (!opts.allowMfaPending && !session.mfaVerified) throw new ServiceError("mfa_required", "Second factor required");
  if (!opts.allowPasswordChangePending && session.user.mustChangePassword) {
    throw new ServiceError("password_change_required", "Password change required");
  }
  if (!opts.allowMfaEnrolmentPending && session.mfaObligation.status === "blocked") {
    throw new ServiceError("mfa_enrolment_required", "A second factor must be enrolled for your role", {
      graceEndsAt: session.mfaObligation.graceEndsAt,
    });
  }
  return session;
}

/** Throws 403 unless the user holds the action (on the project, for project-scoped actions). */
export function requirePermission(user: SessionUser, action: Action, project?: ProjectRef | null): void {
  if (!can(user, action, project)) throw new ServiceError("forbidden", "Not allowed");
}

export function contextFor(session: AuthenticatedSession, req: Request, requestId: string): RequestContext {
  return { actor: session.user, ip: clientIp(req), requestId };
}
