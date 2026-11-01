import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@mdp/db";
import { closeDb, describeDb, openDb } from "./helpers";
import { POST } from "../../../web/app/api/(core)/core/csp-report/route";

/**
 * Browser-facing receiver of CSP violation reports (ADR-0026). Lives with the other public receiver (the KoBo webhook):
 * no session, bounded body, rate limit, summary-only logging.
 */
describeDb("POST /api/core/csp-report", () => {
  let db: Db;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const post = (body: NonNullable<RequestInit["body"]>, headers: Record<string, string> = {}, ip = "198.51.100.77") =>
    POST(
      new Request("http://localhost:3000/api/core/csp-report", {
        method: "POST",
        body,
        headers: { "content-type": "application/csp-report", "x-forwarded-for": ip, ...headers },
        duplex: "half",
      } as RequestInit),
    );

  beforeAll(async () => {
    db = openDb();
    await db.execute(sql`DELETE FROM rate_limits`);
  });
  beforeEach(() => warn.mockClear());
  afterEach(() => warn.mockClear());
  afterAll(async () => {
    warn.mockRestore();
    await closeDb(db);
  });

  it("accepts a report without any session or origin check and logs only a summary", async () => {
    const report = {
      "csp-report": {
        "document-uri": "http://localhost:3000/projects/1?session=abc",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://cdn.evil.example/a.js?k=v",
        "original-policy": "default-src 'self'; script-src 'nonce-xyz'",
        "script-sample": "alert(document.cookie)",
      },
    };
    const res = await post(JSON.stringify(report), { "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(204);
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    const logged = JSON.parse(line) as Record<string, unknown>;
    expect(logged).toMatchObject({ level: "warn", msg: "csp_violation", directive: "script-src-elem", blocked: "https://cdn.evil.example/a.js", document: "http://localhost:3000/projects/1" });
    expect(line).not.toContain("session=abc");
    expect(line).not.toContain("k=v");
    expect(line).not.toContain("nonce-xyz");
    expect(line).not.toContain("document.cookie");
  });

  it("reads the Reporting API format too", async () => {
    const body = [{ type: "csp-violation", url: "http://localhost:3000/map", body: { documentURL: "http://localhost:3000/map", effectiveDirective: "worker-src", blockedURL: "blob" } }];
    const res = await post(JSON.stringify(body), { "content-type": "application/reports+json" });
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ directive: "worker-src", blocked: "blob" });
  });

  it("ignores what is not a report and refuses oversized bodies", async () => {
    expect((await post("not json")).status).toBe(204);
    expect((await post("{}", { "content-type": "text/plain" })).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
    // 16 KiB cap, read as a stream: a chunked body without Content-Length is stopped.
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(1024).fill(0x20));
        c.close();
      },
    });
    expect((await post(big)).status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
  });

  it("rate limits per client address", async () => {
    const ip = "198.51.100.78";
    const max = Number(process.env.CSP_REPORT_RATE_LIMIT_MAX ?? 30);
    const statuses: number[] = [];
    for (let i = 0; i < max + 2; i++) statuses.push((await post("{}", {}, ip)).status);
    expect(statuses.slice(0, max).every((s) => s === 204)).toBe(true);
    expect(statuses.slice(max)).toEqual([429, 429]);
    const last = await post("{}", {}, ip);
    expect(last.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await last.json()).toMatchObject({ error: { code: "rate_limited" } });
  });
});
