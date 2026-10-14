import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { exportAuditDay, exportAuditEvents } from "../src/audit-export";
import { recordAudit } from "../src/audit";
import { type Db } from "../src/client";
import { closeDb, describeDb, ensureCountry, openDb } from "./helpers";

describeDb("daily audit export (AUDIT_EXPORT_DIR)", () => {
  let db: Db;
  let dir: string;
  let countryId: string;
  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TX");
    dir = await mkdtemp(join(tmpdir(), "mdp-audit-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await closeDb(db);
  });

  it("writes one NDJSON file per UTC day with a SHA-256 sidecar, once", async () => {
    // A past day nobody else writes to: rows inserted with an explicit time (INSERT is allowed, changes are not).
    const day = "2001-02-03";
    await db.execute(sql`INSERT INTO audit_events (occurred_at, country_id, action, entity_type, entity_id, new_value)
                         VALUES (${`${day}T10:00:00Z`}::timestamptz, ${countryId}::uuid, 'test.export', 'thing', 'a', '{"n":1}'::jsonb),
                                (${`${day}T23:59:59Z`}::timestamptz, ${countryId}::uuid, 'test.export', 'thing', 'b', null),
                                (${"2001-02-04T00:00:00Z"}::timestamptz, ${countryId}::uuid, 'test.export', 'thing', 'next-day', null)`);
    expect(await exportAuditDay(db, dir, day)).toBe(2);
    const text = await readFile(join(dir, `audit-${day}.ndjson`), "utf8");
    const lines = text.trim().split("\n").map((l) => JSON.parse(l) as { entity_id: string; occurred_at: string; new_value: unknown });
    expect(lines.map((l) => l.entity_id)).toEqual(["a", "b"]);
    expect(lines[0]).toMatchObject({ occurred_at: `${day}T10:00:00.000Z`, new_value: { n: 1 } });
    const sidecar = await readFile(join(dir, `audit-${day}.ndjson.sha256`), "utf8");
    expect(sidecar).toBe(`${createHash("sha256").update(text).digest("hex")}  audit-${day}.ndjson\n`);
    // Never rewritten.
    expect(await exportAuditDay(db, dir, day)).toBeNull();
    expect((await readdir(dir)).filter((f) => f.includes(".partial-"))).toEqual([]);
  });

  it("catches up the last days that have no file yet", async () => {
    await recordAudit(db, { actor: null, countryId, action: "test.export.recent", entityType: "thing" });
    const now = new Date(Date.now() + 86_400_000); // "tomorrow": today becomes a complete day
    const written = await exportAuditEvents(db, dir, { now, days: 2 });
    expect(written.map((d) => d.day)).toEqual([new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)]);
    expect(written.at(-1)!.events).toBeGreaterThan(0);
    expect(await exportAuditEvents(db, dir, { now, days: 2 })).toEqual([]);
    await expect(exportAuditDay(db, dir, "../etc")).rejects.toThrow();
  });
});
