import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Worker health endpoint (container HEALTHCHECK, docs/runbooks/supervision.md).
 *
 * - GET /health: 200 "ok" when the database answers `SELECT 1` within the timeout and pg-boss is started, 503 otherwise.
 *   Used by Docker (and therefore by `docker compose up --wait` during a deployment).
 * - GET /health/details: JSON with the checks, queue sizes and the age of the last KoBo catch-up. Internal only:
 *   answered to loopback callers (`docker compose exec worker ...`) or to a caller presenting WORKER_HEALTH_TOKEN as a
 *   bearer token; 404 for anyone else. The port is not published on the host (deploy/docker-compose.prod.yml).
 */

export interface HealthProbes {
  /** Resolves when the database answered; rejects otherwise. Called with the timeout already applied by the caller. */
  pingDb(): Promise<void>;
  bossStarted(): boolean;
  /** Queue sizes and freshness; may throw (reported as null). */
  details?(): Promise<Record<string, unknown>>;
}

export interface HealthOptions {
  timeoutMs?: number;
  token?: string | null;
}

export interface HealthStatus {
  ok: boolean;
  db: "ok" | "error" | "timeout";
  boss: "started" | "stopped";
  checkedAt: string;
  latencyMs: number;
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HealthTimeout()), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

class HealthTimeout extends Error {
  constructor() {
    super("timeout");
  }
}

export async function checkHealth(probes: HealthProbes, timeoutMs = 2000): Promise<HealthStatus> {
  const started = Date.now();
  let db: HealthStatus["db"] = "ok";
  try {
    await withTimeout(probes.pingDb(), timeoutMs);
  } catch (err) {
    db = err instanceof HealthTimeout ? "timeout" : "error";
  }
  const boss = probes.bossStarted() ? "started" : "stopped";
  return { ok: db === "ok" && boss === "started", db, boss, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started };
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function authorised(req: IncomingMessage, token: string | null | undefined): boolean {
  if (LOOPBACK.has(req.socket.remoteAddress ?? "")) return true;
  if (!token) return false;
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function send(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void {
  res.statusCode = status;
  res.setHeader("content-type", type);
  res.setHeader("cache-control", "no-store");
  res.end(body);
}

export function healthHandler(probes: HealthProbes, options: HealthOptions = {}) {
  const timeoutMs = options.timeoutMs ?? 2000;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? "").split("?")[0];
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
    if (path === "/health") {
      const s = await checkHealth(probes, timeoutMs);
      return send(res, s.ok ? 200 : 503, s.ok ? "ok" : `unhealthy: db=${s.db} boss=${s.boss}`);
    }
    if (path === "/health/details") {
      if (!authorised(req, options.token)) return send(res, 404, "not found");
      const s = await checkHealth(probes, timeoutMs);
      let details: Record<string, unknown> | null = null;
      if (probes.details && s.db === "ok") {
        try {
          details = await withTimeout(probes.details(), timeoutMs * 2);
        } catch {
          details = null;
        }
      }
      return send(res, s.ok ? 200 : 503, JSON.stringify({ ...s, details }), "application/json");
    }
    return send(res, 404, "not found");
  };
}
