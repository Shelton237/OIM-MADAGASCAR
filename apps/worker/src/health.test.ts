import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { checkHealth, healthHandler, type HealthProbes } from "./health";

let server: Server | null = null;

async function serve(probes: HealthProbes, token: string | null = null): Promise<string> {
  const handle = healthHandler(probes, { timeoutMs: 50, token });
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = null;
});

const healthy: HealthProbes = {
  pingDb: async () => undefined,
  bossStarted: () => true,
  details: async () => ({ queues: { "analytics.tick": { created: 1 } }, lastCatchUpAgeSeconds: 42 }),
};

describe("worker health", () => {
  it("is healthy when the database answers and pg-boss is started", async () => {
    expect(await checkHealth(healthy, 50)).toMatchObject({ ok: true, db: "ok", boss: "started" });
    const base = await serve(healthy);
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("answers 503 when the database fails, hangs, or pg-boss is not started", async () => {
    expect(await checkHealth({ ...healthy, pingDb: () => Promise.reject(new Error("down")) }, 50)).toMatchObject({ ok: false, db: "error" });
    expect(await checkHealth({ ...healthy, pingDb: () => new Promise(() => undefined) }, 50)).toMatchObject({ ok: false, db: "timeout" });
    expect(await checkHealth({ ...healthy, bossStarted: () => false }, 50)).toMatchObject({ ok: false, boss: "stopped" });
    const base = await serve({ ...healthy, pingDb: () => new Promise(() => undefined) });
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(503);
  });

  it("serves details to loopback callers, with queue sizes and catch-up age", async () => {
    const base = await serve(healthy);
    const res = await fetch(`${base}/health/details`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; details: { lastCatchUpAgeSeconds: number } };
    expect(body.ok).toBe(true);
    expect(body.details.lastCatchUpAgeSeconds).toBe(42);
  });

  it("reports details as null when they cannot be read, without failing the probe", async () => {
    const base = await serve({ ...healthy, details: () => Promise.reject(new Error("no pgboss schema")) });
    const res = await fetch(`${base}/health/details`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { details: unknown }).details).toBeNull();
  });

  it("returns 404 for unknown paths and 405 for writes", async () => {
    const base = await serve(healthy);
    expect((await fetch(`${base}/other`)).status).toBe(404);
    expect((await fetch(`${base}/health`, { method: "POST" })).status).toBe(405);
  });
});
