import { delay, http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { server } from "@/test-utils/server";
import { fetchJson } from "@/features/dashboards/api/http";
import {
  ApiError,
  anySignal,
  apiFetch,
  connectionErrorKey,
  defaultTimeout,
  DEFAULT_READ_TIMEOUT_MS,
  DEFAULT_WRITE_TIMEOUT_MS,
  NetworkError,
  TimeoutError,
} from "./api";
import { queryRetryDelay, shouldRetryQuery } from "./network";

afterEach(() => {
  // Removes the own property set by the offline test; the jsdom getter on the prototype answers again.
  delete (window.navigator as unknown as { onLine?: boolean }).onLine;
});

describe("apiFetch time limit", () => {
  it("ends a stuck request with a TimeoutError", async () => {
    server.use(
      http.get("*/api/core/slow", async () => {
        await delay("infinite");
        return HttpResponse.json({});
      }),
    );
    const error = await apiFetch("/slow", { timeoutMs: 40 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).timeoutMs).toBe(40);
    expect(connectionErrorKey(error)).toBe("timeout");
  });

  it("rethrows the caller's abort unchanged instead of calling it a timeout", async () => {
    server.use(
      http.get("*/api/core/slow", async () => {
        await delay("infinite");
        return HttpResponse.json({});
      }),
    );
    const controller = new AbortController();
    const pending = apiFetch("/slow", { signal: controller.signal, timeoutMs: 5000 }).catch((e: unknown) => e);
    controller.abort();
    const error = await pending;
    expect(error).not.toBeInstanceOf(TimeoutError);
    expect(error).not.toBeInstanceOf(NetworkError);
    expect(controller.signal.aborted).toBe(true);
  });

  it("lets a fast answer through and keeps ApiError with its field details", async () => {
    server.use(
      http.get("*/api/core/ok", () => HttpResponse.json({ value: 1 })),
      http.post("*/api/core/users", () =>
        HttpResponse.json({ error: { code: "validation_failed", message: "Invalid input", details: [{ path: ["email"], message: "Invalid email" }] } }, { status: 422 }),
      ),
    );
    await expect(apiFetch<{ value: number }>("/ok", { timeoutMs: 1000 })).resolves.toEqual({ value: 1 });
    const error = await apiFetch("/users", { method: "POST", body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).details).toEqual([{ path: ["email"], message: "Invalid email" }]);
    expect(connectionErrorKey(error)).toBeNull();
  });

  it("uses 20 s for reads and a longer limit for writes; false disables it", () => {
    expect(defaultTimeout("GET")).toBe(DEFAULT_READ_TIMEOUT_MS);
    expect(defaultTimeout(undefined)).toBe(20_000);
    expect(defaultTimeout("POST")).toBe(DEFAULT_WRITE_TIMEOUT_MS);
    expect(DEFAULT_WRITE_TIMEOUT_MS).toBeGreaterThan(DEFAULT_READ_TIMEOUT_MS);
  });

  it("runs without a limit when timeoutMs is false", async () => {
    server.use(
      http.post("*/api/core/upload", async () => {
        await delay(60);
        return HttpResponse.json({ ok: true });
      }),
    );
    await expect(apiFetch("/upload", { method: "POST", body: {}, timeoutMs: false })).resolves.toEqual({ ok: true });
  });
});

describe("apiFetch connection errors", () => {
  it("maps a failed connection to a NetworkError (server unreachable)", async () => {
    server.use(http.get("*/api/core/down", () => HttpResponse.error()));
    const error = await apiFetch("/down").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).offline).toBe(false);
    expect(connectionErrorKey(error)).toBe("unreachable");
  });

  it("does not even try while the browser is offline", async () => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    const calls: string[] = [];
    server.use(
      http.get("*/api/core/anything", ({ request }) => {
        calls.push(request.url);
        return HttpResponse.json({});
      }),
    );
    const error = await apiFetch("/anything").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(connectionErrorKey(error)).toBe("offline");
    expect(calls).toEqual([]);
  });

  it("applies the same rules to the dashboards client", async () => {
    server.use(
      http.get("*/api/analytics/slow", async () => {
        await delay("infinite");
        return HttpResponse.json({});
      }),
      http.get("*/api/analytics/down", () => HttpResponse.error()),
    );
    await expect(fetchJson("/api/analytics/slow", { timeoutMs: 40 })).rejects.toBeInstanceOf(TimeoutError);
    await expect(fetchJson("/api/analytics/down")).rejects.toBeInstanceOf(NetworkError);
  });
});

describe("anySignal", () => {
  it("aborts when any input aborts and ignores missing inputs", () => {
    const a = new AbortController();
    const b = new AbortController();
    const { signal, dispose } = anySignal([a.signal, undefined, b.signal]);
    expect(signal.aborted).toBe(false);
    b.abort("stop");
    expect(signal.aborted).toBe(true);
    dispose();
  });

  it("falls back to a relay where AbortSignal.any is missing", () => {
    const original = (AbortSignal as unknown as { any?: unknown }).any;
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true, writable: true });
    try {
      const a = new AbortController();
      const { signal, dispose } = anySignal([a.signal]);
      a.abort();
      expect(signal.aborted).toBe(true);
      dispose();
    } finally {
      Object.defineProperty(AbortSignal, "any", { value: original, configurable: true, writable: true });
    }
  });
});

describe("query retry policy", () => {
  it("never retries a 4xx and retries 5xx and connection errors twice", () => {
    expect(shouldRetryQuery(0, new ApiError(404, "not_found", "x"))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError(422, "validation_failed", "x"))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError(503, "unavailable", "x"))).toBe(true);
    expect(shouldRetryQuery(1, new TimeoutError(20_000))).toBe(true);
    expect(shouldRetryQuery(1, new NetworkError(false))).toBe(true);
    expect(shouldRetryQuery(2, new NetworkError(false))).toBe(false);
  });

  it("backs off exponentially within a ceiling", () => {
    expect(queryRetryDelay(1)).toBe(2000);
    expect(queryRetryDelay(2)).toBe(4000);
    expect(queryRetryDelay(10)).toBe(8000);
  });
});
