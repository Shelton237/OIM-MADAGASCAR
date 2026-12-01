import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, expect, it } from "vitest";
import { forms, type Db } from "@mdp/db";
import { INGESTION_QUEUES } from "@mdp/shared";
import { discoverForms } from "../src/forms";
import { registerIngestionJobs } from "../src/jobs";
import { enqueueSubmission, enqueueCatchUp, type JobSender } from "../src/queue";
import { addAsset, closeDb, describeDb, ensureCountry, makeProject, openDb, startMockKobo, submission, TEST_URL, type MockKobo } from "./helpers";
import { updateConnector } from "../src/connector";
import { makeAdmin, ctxOf } from "./helpers";

let db: Db;
let boss: PgBoss;
let kobo: MockKobo;
let countryId: string;

beforeAll(async () => {
  if (!TEST_URL) return;
  db = openDb();
  countryId = await ensureCountry(db, "MG");
  kobo = await startMockKobo();
  // The consumer loads the persisted connector, unlike discoverForms below.
  // Point it at this file's mock instead of a server closed by another suite.
  const admin = await makeAdmin(db, countryId);
  await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
  boss = new PgBoss({ connectionString: TEST_URL, schema: "pgboss_ingestion_test" });
  boss.on("error", () => undefined);
  await boss.start();
  // The quarantine watch is exercised in quarantine-watch.test.ts; here it must not fire in the middle of a test.
  await registerIngestionJobs(boss, db, () => undefined, { ...process.env, QUARANTINE_WATCH_CRON: "off" });
});
afterAll(async () => {
  await boss?.stop({ graceful: false, timeout: 2000 });
  await kobo?.close();
  if (db) await closeDb(db);
});

async function waitFor<T>(fn: () => Promise<T | null | false>, ms = 15000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout waiting for the worker");
    await new Promise((r) => setTimeout(r, 200));
  }
}

describeDb("pg-boss jobs end to end", () => {
  it("processes a queued webhook submission once, even when queued twice", async () => {
    addAsset(kobo, "aQueue");
    await discoverForms(db, kobo.client(), countryId);
    const sender: JobSender = { send: (name, data, options) => boss.send(name, data, options ?? {}) };
    const p = submission("aQueue");
    const job = { countryId, payload: p, receivedAt: new Date().toISOString(), source: "webhook" as const };
    await enqueueSubmission(sender, job, p._uuid as string);
    await enqueueSubmission(sender, job, p._uuid as string);
    const row = await waitFor(async () => (await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM submissions WHERE kobo_uuid = ${p._uuid as string}`)).rows[0]!.n === "1");
    expect(row).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(Number((await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM submissions WHERE kobo_uuid = ${p._uuid as string}`)).rows[0]!.n)).toBe(1);
  });

  it("runs a catch-up job that recovers missed submissions", async () => {
    const project = await makeProject(db, countryId);
    const admin = await makeAdmin(db, countryId);
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
    addAsset(kobo, "aQueue2");
    for (let i = 0; i < 3; i++) kobo.submissions.get("aQueue2")!.push(submission("aQueue2"));
    await discoverForms(db, kobo.client(), countryId);
    await db.update(forms).set({ projectId: project.id }).where(eq(forms.assetUid, "aQueue2"));
    const sender: JobSender = { send: (name, data, options) => boss.send(name, data, options ?? {}) };
    await enqueueCatchUp(sender, { countryId, mode: "full", requestedBy: admin.id });
    await waitFor(async () => (await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM submissions s JOIN forms f ON f.id = s.form_id WHERE f.asset_uid = 'aQueue2'`)).rows[0]!.n === "3");
    expect(INGESTION_QUEUES.catchUp).toBe("ingestion.catch-up");
  });
});
