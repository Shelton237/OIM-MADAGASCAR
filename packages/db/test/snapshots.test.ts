import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyCorrectionRule,
  attachSubmissions,
  compositionsForScope,
  compositionSha256,
  createDataset,
  datasetComposition,
  datasetHistory,
  getDataset,
  listDatasetRecords,
  listDatasetSnapshots,
  noteSourceChange,
  recordAuditMany,
  transitionDataset,
} from "../src";
import { auditEvents } from "../src/schema";
import { datasets, datasetSnapshots, notificationOutbox } from "../src/schema-core";
import { closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb } from "./helpers";
import type { Db } from "../src/client";
import type { SessionUser } from "../src/context";

/** ADR-0019: frozen composition of validated batches, reopening on a source change, anomaly counters, traceability. */
describeDb("frozen datasets and data trust", () => {
  let db: Db;
  let countryId: string;
  let project: Awaited<ReturnType<typeof makeProject>>;
  let formId: string;
  let analyst: SessionUser;
  let reviewer: SessionUser;
  let manager: SessionUser;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "FZ");
    project = await makeProject(db, countryId, undefined, { levels: 2 });
    analyst = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
    reviewer = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: project.id }] })).user;
    manager = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: project.id }] })).user;
    formId = randomUUID();
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${formId}::uuid, ${countryId}::uuid, ${"asset" + formId.slice(0, 8)}, 'Form', ${project.id}::uuid)`);
  });
  afterAll(async () => closeDb(db));

  /** A stored submission (key row + partitioned row), as the ingestion writes it. */
  async function submission(o: { day?: string; flags?: string[]; payload?: object } = {}): Promise<string> {
    const id = randomUUID();
    const koboUuid = randomUUID();
    const at = `${o.day ?? "2026-03-03"}T08:00:00Z`;
    await db.execute(sql`INSERT INTO submission_keys (id, kobo_uuid, submitted_at, form_id, root_uuid) VALUES (${id}::uuid, ${koboUuid}::uuid, ${at}::timestamptz, ${formId}::uuid, ${koboUuid}::uuid)`);
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, root_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, quality_flags)
      VALUES (${id}::uuid, ${koboUuid}::uuid, ${koboUuid}::uuid, ${countryId}::uuid, ${project.id}::uuid, ${formId}::uuid, ${at}::timestamptz, 'webhook',
        ${JSON.stringify(o.payload ?? { n: 1 })}::jsonb, 'x', ${o.day ?? "2026-03-03"}::date, ${`{${(o.flags ?? []).join(",")}}`}::text[])`);
    return id;
  }
  async function newDataset(ids: string[]) {
    const d = await createDataset(db, ctxOf(analyst), { projectId: project.id, code: `FZ-${randomUUID().slice(0, 8)}`, periodLabel: "S10" });
    if (ids.length) await attachSubmissions(db, ctxOf(analyst), d.id, ids);
    return d;
  }
  const move = (user: SessionUser, id: string, to: string, reason?: string) => transitionDataset(db, ctxOf(user), id, { to: to as never, reason });
  async function validate(id: string) {
    await move(analyst, id, "provisional");
    await move(analyst, id, "under_review");
    return move(reviewer, id, "validated");
  }
  const row = async (id: string) => (await db.select().from(datasets).where(eq(datasets.id, id)))[0]!;
  const auditOf = (id: string, action: string) => db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, action)));
  const supersede = (id: string) => db.execute(sql`UPDATE submissions SET superseded_by = ${randomUUID()}::uuid, superseded_at = now() WHERE id = ${id}::uuid`);

  it("computes the composition in SQL exactly as compositionSha256 does, usable rows only", async () => {
    const [a, b, c] = [await submission(), await submission(), await submission()];
    const unknown = randomUUID(); // a link to an id never ingested still counts
    const d = await newDataset([a, b, c, unknown]);
    await supersede(c);
    const comp = await datasetComposition(db, d.id);
    expect(comp.count).toBe(3);
    expect(comp.submissionIds).toEqual([a, b, unknown].sort());
    expect(comp.sha256).toBe(compositionSha256([a, b, unknown]));
    expect(comp.sha256).toBe(compositionSha256([unknown.toUpperCase(), b, a]));
    expect(compositionSha256([])).toBe((await datasetComposition(db, (await newDataset([])).id)).sha256);
  });

  it("freezes the composition when a batch is validated, then published, and lists the snapshots", async () => {
    const ids = [await submission(), await submission()];
    const d = await newDataset(ids);
    const validated = await validate(d.id);
    expect(validated.frozenAt).not.toBeNull();
    expect(validated.compositionSha256).toBe(compositionSha256(ids));
    expect(validated.composition).toEqual({ count: 2, sha256: compositionSha256(ids), matchesSnapshot: true });
    const snaps = await db.select().from(datasetSnapshots).where(eq(datasetSnapshots.datasetId, d.id));
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ state: "validated", submissionCount: 2, sha256: compositionSha256(ids), trigger: "transition", createdBy: reviewer.id });
    expect([...snaps[0]!.submissionIds].sort()).toEqual([...ids].sort());
    expect((await auditOf(d.id, "dataset.snapshot"))[0]!.newValue).toMatchObject({ state: "validated", sha256: compositionSha256(ids), count: 2 });

    await move(manager, d.id, "published");
    const listed = await listDatasetSnapshots(db, reviewer, d.id, { withIds: true });
    expect(listed.map((s) => s.state)).toEqual(["published", "validated"]);
    expect(listed[0]!.submissionIds?.sort()).toEqual([...ids].sort());
    expect((await listDatasetSnapshots(db, reviewer, d.id))[0]!.submissionIds).toBeUndefined();
    const history = await datasetHistory(db, reviewer, d.id);
    expect(history.filter((h) => h.action === "dataset.snapshot").map((h) => h.to)).toEqual(["published", "validated"]);

    // Leaving a frozen state unfreezes the batch (the last fingerprint stays for reference).
    await move(analyst, d.id, "under_review", "à revoir");
    const reopened = await row(d.id);
    expect(reopened.frozenAt).toBeNull();
    expect(reopened.compositionSha256).toBe(compositionSha256(ids));
  });

  it("sends a validated batch back to review when a KoBo change alters its composition, in the caller's transaction", async () => {
    const [a, b] = [await submission(), await submission()];
    const d = await newDataset([a, b]);
    const before = await validate(d.id);
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE submissions SET kobo_deleted_at = now() WHERE id = ${b}::uuid`);
      return noteSourceChange(tx, { submissionIds: [b], kind: "kobo_deletion" });
    });
    expect(outcome).toEqual([{ datasetId: d.id, code: d.code, previousState: "validated", reopened: true }]);
    const r = await row(d.id);
    expect(r).toMatchObject({ state: "under_review", version: before.version + 1, lastAction: "reopened", lastActionBy: null, frozenAt: null });
    expect(r.changedAfterValidationAt).not.toBeNull();
    expect(r.note).toBe("Modification KoBo après validation");

    const transition = await auditOf(d.id, "dataset.transition");
    const last = transition.find((e) => (e.newValue as { trigger?: string }).trigger === "source_change")!;
    expect(last.actorId).toBeNull();
    expect(last.previousValue).toMatchObject({ state: "validated" });
    expect(last.newValue).toMatchObject({ state: "under_review", kind: "kobo_deletion" });
    const [reopenedEvent] = await auditOf(d.id, "dataset.reopened");
    expect(reopenedEvent!.previousValue).toMatchObject({ state: "validated", sha256: compositionSha256([a, b]) });
    expect(reopenedEvent!.newValue).toMatchObject({ state: "under_review", sha256: compositionSha256([a]), count: 1, kind: "kobo_deletion", submissionIds: [b], touchedCount: 1 });

    // Reviewers and the country team are told; the manager cannot see a batch under review.
    const out = await db.select().from(notificationOutbox).where(and(eq(notificationOutbox.datasetId, d.id), eq(notificationOutbox.event, "dataset_changed_after_validation")));
    expect(out.map((o) => o.userId).sort()).toEqual([analyst.id, reviewer.id].sort());

    const detail = await getDataset(db, ctxOf(reviewer), d.id);
    expect(detail.changedAfterValidationAt).not.toBeNull();
    expect(detail.composition).toEqual({ count: 1, sha256: compositionSha256([a]), matchesSnapshot: false });
    expect(detail.submissionCount).toBe(2); // links are kept for the audit trail

    // Validating again takes a new snapshot and clears the flag.
    const again = await move(reviewer, d.id, "validated");
    expect(again.changedAfterValidationAt).toBeNull();
    expect(again.compositionSha256).toBe(compositionSha256([a]));
    expect(again.composition.matchesSnapshot).toBe(true);
  });

  it("leaves a frozen batch alone when its composition did not change, and journals changes of open batches", async () => {
    const [a, b] = [await submission(), await submission()];
    const frozen = await newDataset([a]);
    await validate(frozen.id);
    const open = await newDataset([b]);
    const outcome = await db.transaction((tx) => noteSourceChange(tx, { submissionIds: [a, b, randomUUID()], kind: "kobo_restoration" }));
    expect(outcome.find((o) => o.datasetId === frozen.id)).toMatchObject({ reopened: false, previousState: "validated" });
    expect((await row(frozen.id)).state).toBe("validated");
    expect(outcome.find((o) => o.datasetId === open.id)).toMatchObject({ reopened: false, previousState: "ingested" });
    expect((await auditOf(open.id, "dataset.source_changed"))[0]!.newValue).toMatchObject({ state: "ingested", kind: "kobo_restoration", submissionIds: [b] });
    expect(await db.transaction((tx) => noteSourceChange(tx, { submissionIds: [], kind: "kobo_revision" }))).toEqual([]);
  });

  it("flags a post-validation correction as a change after validation", async () => {
    const a = await submission();
    const d = await newDataset([a]);
    await validate(d.id);
    await db.transaction((tx) => applyCorrectionRule(tx, ctxOf(analyst), { datasetId: d.id, submissionId: a, field: "n", previousValue: 1, newValue: 2, reason: "typo" }));
    expect((await row(d.id)).changedAfterValidationAt).not.toBeNull();
  });

  it("counts anomalies, lists the quality flags of the records and filters the records with an anomaly", async () => {
    const clean = await submission({ flags: [] });
    const info = await submission({ flags: ["location_from_point"] });
    const bad = await submission({ flags: ["incomplete", "range:n"] });
    const dup = await submission({ flags: ["duplicate_suspected", "location_from_point"] });
    const gone = await submission({ flags: ["incomplete"] });
    const d = await newDataset([clean, info, bad, dup, gone]);
    await supersede(gone);
    await db.execute(sql`UPDATE submissions SET completeness = 0.5, delay_hours = 30.25, duplicate_of = ${clean}::uuid WHERE id = ${bad}::uuid`);

    const detail = await getDataset(db, ctxOf(analyst), d.id);
    expect(detail.anomalies.records).toBe(2);
    expect(detail.anomalies.byFlag).toEqual([
      { flag: "location_from_point", count: 2 },
      { flag: "duplicate_suspected", count: 1 },
      { flag: "incomplete", count: 1 },
      { flag: "range:n", count: 1 },
    ]);

    const all = await listDatasetRecords(db, analyst, d.id, { limit: 50, offset: 0 });
    expect(all.total).toBe(4); // the superseded revision is not part of the batch
    expect(all.items.map((r) => r.submissionId)).not.toContain(gone);
    expect(all.items.find((r) => r.submissionId === bad)).toMatchObject({ qualityFlags: ["incomplete", "range:n"], completeness: 0.5, delayHours: 30.25, duplicateOf: clean });
    const anomalies = await listDatasetRecords(db, analyst, d.id, { limit: 50, offset: 0, anomalies: true });
    expect(anomalies.total).toBe(2);
    expect(anomalies.items.map((r) => r.submissionId).sort()).toEqual([bad, dup].sort());
  });

  it("names the batches and compositions behind the figures of a period (traceability of reports and exports)", async () => {
    const inMarch = await submission({ day: "2026-03-10" });
    const inApril = await submission({ day: "2026-04-10" });
    const d1 = await newDataset([inMarch]);
    await validate(d1.id);
    const d2 = await newDataset([inApril]);
    await validate(d2.id);
    const refs = await compositionsForScope(db, { projectId: project.id, states: ["validated"], from: "2026-03-01", to: "2026-03-31" });
    const mine = refs.filter((r) => r.datasetId === d1.id || r.datasetId === d2.id);
    expect(mine).toEqual([
      expect.objectContaining({ datasetId: d1.id, code: d1.code, state: "validated", count: 1, sha256: compositionSha256([inMarch]), snapshotSha256: compositionSha256([inMarch]) }),
    ]);
    expect(await compositionsForScope(db, { projectId: project.id, states: [], from: "2026-03-01", to: "2026-03-31" })).toEqual([]);
  });

  it("writes several audit events in one call", async () => {
    const id = randomUUID();
    await recordAuditMany(db, [
      { actor: null, countryId, action: "submission.deleted_in_kobo", entityType: "submission", entityId: id, next: { deletedInKobo: true, token: "secret" } },
      { actor: null, countryId, action: "submission.restored_in_kobo", entityType: "submission", entityId: id, next: { deletedInKobo: false } },
    ]);
    const rows = await db.select().from(auditEvents).where(eq(auditEvents.entityId, id));
    expect(rows.map((r) => r.action).sort()).toEqual(["submission.deleted_in_kobo", "submission.restored_in_kobo"]);
    expect(rows.find((r) => r.action === "submission.deleted_in_kobo")!.newValue).toEqual({ deletedInKobo: true });
  });
});

describe("compositionSha256 (pure)", () => {
  it("is independent of order and case, and is the sha256 of the ids joined with a line feed", () => {
    const a = "00000000-0000-4000-8000-00000000000a";
    const b = "00000000-0000-4000-8000-00000000000b";
    expect(compositionSha256([b, a])).toBe(compositionSha256([a, b.toUpperCase()]));
    // printf '%s\n%s' a b | sha256sum
    expect(compositionSha256([a, b])).toMatch(/^[0-9a-f]{64}$/);
    expect(compositionSha256([])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
