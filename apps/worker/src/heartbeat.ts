import type { HealthStatus } from "./health";

/**
 * Outbound heartbeat of the worker (docs/runbooks/supervision.md §2 bis).
 *
 * The worker is not reachable from the internet, so an external monitor cannot poll it. Instead, when
 * WORKER_HEARTBEAT_URL is set (a healthchecks.io-style ping URL), the worker posts a short status line to it every
 * WORKER_HEARTBEAT_INTERVAL_SECONDS: the URL itself when everything is fine, `<URL>/fail` when the database or pg-boss
 * is down or when the last KoBo catch-up is older than WORKER_CATCHUP_MAX_AGE_SECONDS. A dead or frozen worker sends
 * nothing, and the monitoring service raises the alert once its period and grace time are exceeded.
 *
 * The body is a single line of counters (no URL, no token, no payload). Failures to reach the monitoring service are
 * logged without the URL (it contains the check's secret identifier) and never stop the worker.
 */

export interface HeartbeatConfig {
  url: string;
  intervalMs: number;
  /** 0 disables the catch-up freshness check. */
  catchUpMaxAgeSeconds: number;
}

export interface HeartbeatDetails {
  lastCatchUpAgeSeconds: number | null;
  queues: Record<string, Record<string, number>>;
}

export interface HeartbeatInput {
  health: HealthStatus;
  details: HeartbeatDetails | null;
}

export interface HeartbeatVerdict {
  ok: boolean;
  reasons: string[];
  body: string;
}

type Env = Record<string, string | undefined>;
type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
type Log = (level: string, msg: string, extra?: Record<string, unknown>) => void;

function intEnv(env: Env, name: string, fallback: number, min: number, max: number, allowZero = false): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number of seconds`);
  const n = Number(raw);
  if (allowZero && n === 0) return 0;
  if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}${allowZero ? " (or 0)" : ""}`);
  return n;
}

/** Null when the heartbeat is not configured. Throws on an invalid value so that a typo is visible at start-up. */
export function heartbeatConfigFromEnv(env: Env = process.env): HeartbeatConfig | null {
  const raw = env.WORKER_HEARTBEAT_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("WORKER_HEARTBEAT_URL must be an https URL");
  }
  if (url.protocol !== "https:") throw new Error("WORKER_HEARTBEAT_URL must be an https URL");
  const intervalSeconds = intEnv(env, "WORKER_HEARTBEAT_INTERVAL_SECONDS", 300, 60, 3600);
  const catchUpMaxAgeSeconds = intEnv(env, "WORKER_CATCHUP_MAX_AGE_SECONDS", 7200, 300, 7 * 24 * 3600, true);
  return { url: raw.replace(/\/+$/, ""), intervalMs: intervalSeconds * 1000, catchUpMaxAgeSeconds };
}

export function evaluateHeartbeat(input: HeartbeatInput, cfg: HeartbeatConfig): HeartbeatVerdict {
  const reasons: string[] = [];
  if (!input.health.ok) reasons.push("worker_unhealthy");
  const age = input.details?.lastCatchUpAgeSeconds ?? null;
  // No connector yet (null age) is not a failure: the platform may legitimately run without KoBo.
  if (cfg.catchUpMaxAgeSeconds > 0 && age !== null && age > cfg.catchUpMaxAgeSeconds) reasons.push("catchup_stale");
  let failed = 0;
  let pending = 0;
  for (const states of Object.values(input.details?.queues ?? {})) {
    failed += states.failed ?? 0;
    pending += (states.created ?? 0) + (states.retry ?? 0);
  }
  const parts = [
    reasons.length ? `status=fail reasons=${reasons.join(",")}` : "status=ok",
    `db=${input.health.db}`,
    `boss=${input.health.boss}`,
    `catchup_age_s=${age ?? "none"}`,
    `pending_jobs=${pending}`,
    `failed_jobs=${failed}`,
  ];
  return { ok: reasons.length === 0, reasons, body: parts.join(" ") };
}

export async function sendHeartbeat(cfg: HeartbeatConfig, verdict: HeartbeatVerdict, fetchFn: FetchFn, log: Log = () => undefined): Promise<void> {
  const target = verdict.ok ? cfg.url : `${cfg.url}/fail`;
  try {
    const res = await fetchFn(target, {
      method: "POST",
      body: verdict.body,
      headers: { "content-type": "text/plain; charset=utf-8" },
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
    if (!res.ok) log("warn", "heartbeat ping refused", { status: res.status });
  } catch (err) {
    // Never log the URL: its path is the check's secret identifier.
    log("warn", "heartbeat ping failed", { err: err instanceof Error ? err.message : String(err) });
  }
}

export function startHeartbeat(opts: { cfg: HeartbeatConfig; probe: () => Promise<HeartbeatInput>; fetch: FetchFn; log: Log }): { stop(): void } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    let verdict: HeartbeatVerdict;
    try {
      verdict = evaluateHeartbeat(await opts.probe(), opts.cfg);
    } catch (err) {
      verdict = { ok: false, reasons: ["probe_error"], body: "status=fail reasons=probe_error" };
      opts.log("warn", "heartbeat probe failed", { err: err instanceof Error ? err.message : String(err) });
    }
    if (stopped) return;
    await sendHeartbeat(opts.cfg, verdict, opts.fetch, opts.log);
    if (!stopped) timer = setTimeout(() => void tick(), opts.cfg.intervalMs);
  };
  timer = setTimeout(() => void tick(), 0);
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
