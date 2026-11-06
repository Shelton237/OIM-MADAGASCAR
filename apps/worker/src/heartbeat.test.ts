import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateHeartbeat, heartbeatConfigFromEnv, sendHeartbeat, startHeartbeat, type HeartbeatInput } from "./heartbeat";

const okHealth = { ok: true, db: "ok" as const, boss: "started" as const, checkedAt: "2026-11-06T00:00:00.000Z", latencyMs: 3 };
const cfg = { url: "https://hc-ping.com/abc", intervalMs: 300_000, catchUpMaxAgeSeconds: 7200 };

function input(over: Partial<HeartbeatInput> = {}): HeartbeatInput {
  return { health: okHealth, details: { lastCatchUpAgeSeconds: 120, queues: { "ingestion.catchup": { failed: 2, created: 1 } } }, ...over };
}

describe("heartbeat configuration", () => {
  it("is disabled when WORKER_HEARTBEAT_URL is empty", () => {
    expect(heartbeatConfigFromEnv({})).toBeNull();
    expect(heartbeatConfigFromEnv({ WORKER_HEARTBEAT_URL: "  " })).toBeNull();
  });

  it("reads the URL, the interval and the catch-up threshold with safe defaults", () => {
    expect(heartbeatConfigFromEnv({ WORKER_HEARTBEAT_URL: "https://hc-ping.com/abc" })).toEqual(cfg);
    expect(
      heartbeatConfigFromEnv({
        WORKER_HEARTBEAT_URL: "https://hc-ping.com/abc/",
        WORKER_HEARTBEAT_INTERVAL_SECONDS: "60",
        WORKER_CATCHUP_MAX_AGE_SECONDS: "0",
      }),
    ).toEqual({ url: "https://hc-ping.com/abc", intervalMs: 60_000, catchUpMaxAgeSeconds: 0 });
  });

  it("refuses a non-https URL and out-of-range numbers", () => {
    expect(() => heartbeatConfigFromEnv({ WORKER_HEARTBEAT_URL: "http://hc-ping.com/abc" })).toThrow(/https/);
    expect(() => heartbeatConfigFromEnv({ WORKER_HEARTBEAT_URL: "https://hc-ping.com/abc", WORKER_HEARTBEAT_INTERVAL_SECONDS: "10" })).toThrow(/INTERVAL/);
    expect(() => heartbeatConfigFromEnv({ WORKER_HEARTBEAT_URL: "https://hc-ping.com/abc", WORKER_CATCHUP_MAX_AGE_SECONDS: "abc" })).toThrow(/CATCHUP/);
  });
});

describe("heartbeat verdict", () => {
  it("is ok when the worker is healthy and the catch-up is recent", () => {
    const v = evaluateHeartbeat(input(), cfg);
    expect(v.ok).toBe(true);
    expect(v.reasons).toEqual([]);
    expect(v.body).toContain("db=ok");
    expect(v.body).toContain("catchup_age_s=120");
    expect(v.body).toContain("failed_jobs=2");
  });

  it("fails when the database or pg-boss is down", () => {
    const v = evaluateHeartbeat(input({ health: { ...okHealth, ok: false, db: "timeout" }, details: null }), cfg);
    expect(v.ok).toBe(false);
    expect(v.reasons).toContain("worker_unhealthy");
  });

  it("fails when the KoBo catch-up is older than the threshold, unless the check is disabled or no connector exists", () => {
    const stale = input({ details: { lastCatchUpAgeSeconds: 9000, queues: {} } });
    expect(evaluateHeartbeat(stale, cfg)).toMatchObject({ ok: false, reasons: ["catchup_stale"] });
    expect(evaluateHeartbeat(stale, { ...cfg, catchUpMaxAgeSeconds: 0 }).ok).toBe(true);
    expect(evaluateHeartbeat(input({ details: { lastCatchUpAgeSeconds: null, queues: {} } }), cfg).ok).toBe(true);
  });

  it("never puts queue payloads or URLs in the body", () => {
    const v = evaluateHeartbeat(input(), cfg);
    expect(v.body).not.toContain("http");
    expect(v.body.length).toBeLessThan(300);
  });
});

describe("heartbeat sending", () => {
  it("posts to the URL on success and to /fail on failure", async () => {
    const fetchFn = vi.fn(async () => new Response("OK", { status: 200 }));
    await sendHeartbeat(cfg, { ok: true, reasons: [], body: "db=ok" }, fetchFn);
    await sendHeartbeat(cfg, { ok: false, reasons: ["catchup_stale"], body: "db=ok" }, fetchFn);
    expect(fetchFn.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["https://hc-ping.com/abc", "https://hc-ping.com/abc/fail"]);
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe("POST");
    expect(init.body).toBe("db=ok");
  });

  it("never throws when the monitoring service is unreachable", async () => {
    const log = vi.fn();
    await expect(sendHeartbeat(cfg, { ok: true, reasons: [], body: "" }, async () => Promise.reject(new Error("offline")), log)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("warn", "heartbeat ping failed", expect.objectContaining({ err: "offline" }));
    expect(JSON.stringify(log.mock.calls)).not.toContain("hc-ping.com/abc");
  });
});

describe("heartbeat loop", () => {
  afterEach(() => vi.useRealTimers());

  it("pings at start and then at every interval until stopped", async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response("OK"));
    const probe = vi.fn(async () => input());
    const hb = startHeartbeat({ cfg: { ...cfg, intervalMs: 60_000 }, probe, fetch: fetchFn, log: () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    hb.stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("reports a failure when the probe itself throws", async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response("OK"));
    const hb = startHeartbeat({ cfg, probe: async () => Promise.reject(new Error("boom")), fetch: fetchFn, log: () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe("https://hc-ping.com/abc/fail");
    hb.stop();
  });
});
