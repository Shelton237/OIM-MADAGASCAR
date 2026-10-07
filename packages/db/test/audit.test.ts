import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { auditToCsv, listAudit, recordAudit, sanitizeForAudit } from "../src/audit";
import { type Db } from "../src/client";
import { auditEvents } from "../src/schema";
import { closeDb, describeDb, ensureCountry, openDb } from "./helpers";

it("sanitizeForAudit removes credential-like fields at any depth", () => {
  const out = sanitizeForAudit({ email: "a@b.c", passwordHash: "x", nested: { token: "t", ok: 1 }, list: [{ secret: "s", n: 2 }] });
  expect(out).toEqual({ email: "a@b.c", nested: { ok: 1 }, list: [{ n: 2 }] });
});

/** Drizzle wraps driver errors; the PostgreSQL message is on `cause`. */
async function expectAppendOnly(p: PromiseLike<unknown>): Promise<void> {
  let err: { message: string; cause?: { message?: string; code?: string } } | undefined;
  try {
    await p;
  } catch (e) {
    err = e as typeof err;
  }
  expect(err, "statement must be rejected").toBeDefined();
  expect(err?.cause?.message ?? err?.message).toMatch(/append-only/);
  expect(err?.cause?.code).toBe("23001");
}

describeDb("audit log (append-only)", () => {
  let db: Db;
  let countryId: string;
  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TA");
  });
  afterAll(async () => closeDb(db));

  async function insertOne(action = "test.event") {
    await recordAudit(db, {
      actor: { id: "00000000-0000-4000-8000-000000000001", email: "actor@example.test" },
      countryId,
      action,
      entityType: "thing",
      entityId: "42",
      previous: { a: 1 },
      next: { a: 2, password: "must-not-be-stored" },
    });
    const [row] = await listAudit(db, { action });
    return row!;
  }

  it("stores actor, timestamp, previous and new value, without secrets", async () => {
    const row = await insertOne("test.store");
    expect(row.actorEmail).toBe("actor@example.test");
    expect(row.occurredAt).toBeInstanceOf(Date);
    expect(row.previousValue).toEqual({ a: 1 });
    expect(row.newValue).toEqual({ a: 2 });
  });

  it("rejects UPDATE at database level", async () => {
    const row = await insertOne("test.update");
    await expectAppendOnly(db.execute(sql`UPDATE audit_events SET action = 'tampered' WHERE id = ${row.id}`));
  });

  it("rejects DELETE at database level", async () => {
    const row = await insertOne("test.delete");
    await expectAppendOnly(db.delete(auditEvents).where(sql`id = ${row.id}`));
  });

  it("rejects TRUNCATE at database level", async () => {
    await insertOne("test.truncate");
    await expectAppendOnly(db.execute(sql`TRUNCATE audit_events`));
  });

  it("exports CSV with header, quoting and formula neutralisation", async () => {
    await recordAudit(db, { actor: null, countryId, action: "test.csv", entityType: "t", entityId: '=cmd|"x"', next: { note: 'a,"b"' } });
    const csv = auditToCsv(await listAudit(db, { action: "test.csv" }));
    const [header, line] = csv.split("\r\n");
    expect(header).toContain("occurred_at");
    expect(line).toContain(`"'=cmd|""x"""`);
    expect(line).toContain('{""note"":""a,\\""b\\""""}');
  });

  it("filters by project scope", async () => {
    expect(await listAudit(db, { restrictToProjects: [] })).toEqual([]);
  });
});
