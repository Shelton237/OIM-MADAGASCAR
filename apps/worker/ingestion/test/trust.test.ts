import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { auditEvents, datasets, forms, takeSnapshot, type Db, type FormRow, type SessionUser } from "@mdp/db";
import { runCatchUp, runReconcile } from "../src/catchup";
import { discoverForms, syncFormSchema } from "../src/forms";
import { ingestSubmission, type IngestDeps } from "../src/ingest";
import { clearOutlierStatsCache } from "../src/quality";
import { reprocessForm } from "../src/reprocess";
import { addAsset, alertCollector, closeDb, describeDb, ensureCountry, makeAdmin, makeProject, openDb, seedReference, startMockKobo, submission, type MockKobo } from "./helpers";

/**
 * Data trust (ADR-0019) through the real ingestion path: a KoBo change touching a validated or published batch sends it
 * back to review in the same transaction and is audited; quality metrics and validation rules are computed and stored.
 */

let db: Db;
let countryId: string;
let admin: SessionUser;
let kobo: MockKobo;
let projectId: string;
let deps: IngestDeps;
const collector = alertCollector();

const job = (payload: Record<string, unknown>, source: "webhook" | "catchup" = "webhook") => ({ countryId, payload, receivedAt: new Date().toISOString(), source });
const formRow = async (id: string): Promise<FormRow> => (await db.select().from(forms).where(eq(forms.id, id)))[0]!;

async function newForm(uid: string, normalisation?: Record<string, unknown>): Promise<FormRow> {
  addAsset(kobo, uid);
  await discoverForms(db, kobo.client(), countryId);
  const [form] = await db.select().from(forms).where(and(eq(forms.assetUid, uid), eq(forms.countryId, countryId)));
  await db.update(forms).set({ projectId, ...(normalisation ? { normalisation } : {}) }).where(eq(forms.id, form!.id));
  await syncFormSchema(db, kobo.client(), form!);
  return formRow(form!.id);
}

/** A batch already validated or published, frozen as a validation would freeze it. */
async function frozenLot(ids: string[], state: "validated" | "published"): Promise<{ id: string; code: string }> {
  const code = `LOT-${randomUUID().slice(0, 8)}`;
  const r = await db.execute<{ id: string }>(sql`INSERT INTO datasets (country_id, project_id, code, name, state) VALUES (${countryId}, ${projectId}, ${code}, 'Lot', ${state}) RETURNING id`);
  const id = String(r.rows[0]!.id);
  for (const s of ids) await db.execute(sql`INSERT INTO dataset_submissions (dataset_id, submission_id) VALUES (${id}, ${s})`);
  await takeSnapshot(db, { id, countryId, projectId }, { state, actor: null });
  return { id, code };
}

const lot = async (id: string) => (await db.select().from(datasets).where(eq(datasets.id, id)))[0]!;
const audit = (entityId: string, action: string) => db.select().from(auditEvents).where(and(eq(auditEvents.entityId, entityId), eq(auditEvents.action, action)));
async function stored(id: string) {
  const r = await db.execute<{ quality_flags: string[]; completeness: number | null; delay_hours: number | null; duplicate_of: string | null; normalisation_version: number }>(
    sql`SELECT quality_flags, completeness::float8 AS completeness, delay_hours::float8 AS delay_hours, duplicate_of::text AS duplicate_of, normalisation_version
        FROM submissions WHERE id = ${id}`,
  );
  return r.rows[0]!;
}
const hours = (p: Record<string, unknown>) => Math.round(((Date.parse(`${p._submission_time as string}Z`) - Date.parse(p.end as string)) / 3_600_000) * 100) / 100;

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return;
  db = openDb();
  countryId = await ensureCountry(db, "MT");
  admin = await makeAdmin(db, countryId);
  projectId = (await makeProject(db, countryId)).id;
  await seedReference(db, countryId);
  kobo = await startMockKobo();
  deps = { db, alert: collector.sink, kobo: async () => kobo.client() };
});
afterAll(async () => {
  await kobo?.close();
  if (db) await closeDb(db);
});

describeDb("a KoBo change never alters a validated figure silently (ADR-0019)", () => {
  it("keeps a KoBo edit of a validated record, journals it and sends the batch back to review", async () => {
    const form = await newForm("tEdit");
    const original = submission("tEdit", { personnes: 3 });
    const first = await ingestSubmission(deps, job(original), { form });
    const frozen = await frozenLot([first.submissionId!], "validated");

    const edited = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${original._uuid}`, personnes: 5 };
    const second = await ingestSubmission(deps, job(edited), { form });
    expect(second).toMatchObject({ status: "inserted", superseded: [first.submissionId], reopened: [frozen.code] });

    const after = await lot(frozen.id);
    expect(after.state).toBe("under_review");
    expect(after.changedAfterValidationAt).not.toBeNull();
    expect(after.frozenAt).toBeNull();

    const [revised] = await audit(second.submissionId!, "submission.revised");
    expect(revised!.actorId).toBeNull();
    expect(revised!.previousValue).toMatchObject({ superseded: [{ id: first.submissionId, payloadSha256: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    expect(revised!.newValue).toMatchObject({ id: second.submissionId, datasetId: frozen.id, source: "webhook" });
    expect(JSON.stringify(revised!.newValue)).not.toContain("personnes"); // hashes only, never the payload
    const [reopened] = await audit(frozen.id, "dataset.reopened");
    expect(reopened!.newValue).toMatchObject({ state: "under_review", kind: "kobo_revision", touchedCount: 2 });

    const journal = await db.execute<{ details: { revision?: { reopened?: string[] } } }>(sql`SELECT details FROM ingestion_logs WHERE kobo_uuid = ${edited._uuid} AND result = 'success'`);
    expect(journal.rows[0]!.details.revision!.reopened).toEqual([frozen.code]);
    // The edit counts, in a batch that is under review again.
    const obs = await db.execute<{ personnes: string; state: string }>(sql`SELECT o.data->>'personnes' AS personnes, o.state FROM analytics_observations o WHERE o.dataset_id = ${frozen.id}`);
    expect(obs.rows).toEqual([{ personnes: "5", state: "under_review" }]);
  });

  it("does not reopen a frozen batch for a late, older revision that changes nothing it holds", async () => {
    const form = await newForm("tLate");
    const original = submission("tLate");
    const edit = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${original._uuid}` };
    const live = await ingestSubmission(deps, job(edit), { form });
    const frozen = await frozenLot([live.submissionId!], "published");
    const late = await ingestSubmission(deps, job(original, "catchup"), { form });
    expect(late.supersededBy).toBe(live.submissionId);
    expect(late.reopened).toBeUndefined();
    expect((await lot(frozen.id)).state).toBe("published");
    expect(await audit(frozen.id, "dataset.reopened")).toHaveLength(0);
  });

  it("reopens a published batch when the reconciliation finds a deletion, and journals deletions and restorations", async () => {
    const form = await newForm("tRecon");
    const [a, b] = [submission("tRecon"), submission("tRecon")];
    const list = kobo.submissions.get("tRecon")!;
    list.push(a, b);
    await runCatchUp(deps, { countryId, formId: form.id, mode: "full", requestedBy: admin.id });
    const ids = Object.fromEntries(
      (await db.execute<{ id: string; kobo_uuid: string }>(sql`SELECT id::text AS id, kobo_uuid::text AS kobo_uuid FROM submissions WHERE form_id = ${form.id}`)).rows.map((r) => [r.kobo_uuid, r.id]),
    );
    const frozen = await frozenLot([ids[a._uuid as string]!, ids[b._uuid as string]!], "published");

    list.splice(list.indexOf(b), 1);
    const r = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ deleted: 1 });
    expect((await lot(frozen.id)).state).toBe("under_review");
    const [deleted] = await audit(ids[b._uuid as string]!, "submission.deleted_in_kobo");
    expect(deleted!.previousValue).toEqual({ deletedInKobo: false });
    expect(deleted!.newValue).toMatchObject({ deletedInKobo: true, formId: form.id, koboUuid: b._uuid, source: "reconcile" });
    expect((await audit(frozen.id, "dataset.reopened"))[0]!.newValue).toMatchObject({ kind: "kobo_deletion", count: 1 });

    // Listed again: restored and journaled; the batch is no longer frozen, its history records the change.
    list.push(b);
    const again = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(again.forms[0]).toMatchObject({ restored: 1 });
    expect(await audit(ids[b._uuid as string]!, "submission.restored_in_kobo")).toHaveLength(1);
    expect((await audit(frozen.id, "dataset.source_changed"))[0]!.newValue).toMatchObject({ kind: "kobo_restoration", state: "under_review" });
    // A run that changes nothing writes nothing.
    await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(await audit(ids[b._uuid as string]!, "submission.restored_in_kobo")).toHaveLength(1);
  });
});

describeDb("quality metrics and validation rules at normalisation (ADR-0019)", () => {
  it("stores delay, completeness and rule flags, and exposes them to analytics", async () => {
    const form = await newForm("tQual", {
      requiredFields: ["lieu/region", "personnes", "sexe", "ethnie"],
      rules: [
        { field: "personnes", kind: "range", min: 1, max: 5 },
        { field: "lieu/district", kind: "regex", pattern: "[A-Z][a-z]+" },
        { field: "contact", kind: "required" },
        { field: "sexe", kind: "regex", pattern: "f|m" },
      ],
    });
    const p = submission("tQual", { personnes: 9 });
    const r = await ingestSubmission(deps, job(p), { form });
    const row = await stored(r.submissionId!);
    expect(row.completeness).toBe(0.75);
    expect(row.delay_hours).toBe(hours(p));
    expect(row.delay_hours).toBeGreaterThan(0);
    expect(row.duplicate_of).toBeNull();
    expect(row.normalisation_version).toBe(2);
    expect(row.quality_flags).toEqual(expect.arrayContaining(["incomplete", "range:personnes", "regex:lieu/district", "required:contact"]));
    expect(row.quality_flags).not.toContain("regex:sexe");

    const obs = await db.execute<{ complete: string; completeness: string; delay: string; duplicate: string; has_flag: boolean }>(sql`
      SELECT data->>'_complete' AS complete, data->>'_completeness' AS completeness, data->>'_delay_hours' AS delay, data->>'_duplicate' AS duplicate,
             (data->'_flags') ? 'range:personnes' AS has_flag
      FROM analytics_observations WHERE id = ${r.submissionId}`);
    expect(obs.rows[0]).toMatchObject({ complete: "no", duplicate: "no", has_flag: true });
    expect(Number(obs.rows[0]!.completeness)).toBe(0.75);
    expect(Number(obs.rows[0]!.delay)).toBe(hours(p));
  });

  it("takes the required questions of the XLSForm when the form names none", async () => {
    const form = await newForm("tReq");
    const full = await ingestSubmission(deps, job(submission("tReq")), { form });
    const missing = await ingestSubmission(deps, job(submission("tReq", { "lieu/region": "" })), { form });
    expect(await stored(full.submissionId!)).toMatchObject({ completeness: 1 });
    expect((await stored(full.submissionId!)).quality_flags).not.toContain("incomplete");
    expect(await stored(missing.submissionId!)).toMatchObject({ completeness: 0 });
    expect((await stored(missing.submissionId!)).quality_flags).toContain("incomplete");
  });

  it("suspects a duplicate when another record of the project has the same signature, never a revision of the same one", async () => {
    const form = await newForm("tDup", { duplicateKey: ["personnes", "sexe"] });
    const p1 = submission("tDup", { personnes: 4 });
    const one = await ingestSubmission(deps, job(p1), { form });
    const two = await ingestSubmission(deps, job(submission("tDup", { personnes: 4 })), { form });
    const other = await ingestSubmission(deps, job(submission("tDup", { personnes: 6 })), { form });
    const unsigned = await ingestSubmission(deps, job(submission("tDup", { personnes: undefined })), { form });
    expect(one.duplicateOf).toBeNull();
    expect(two.duplicateOf).toBe(one.submissionId);
    expect(other.duplicateOf).toBeNull();
    expect(unsigned.duplicateOf).toBeNull();
    expect((await stored(two.submissionId!)).quality_flags).toContain("duplicate_suspected");
    const dup = await db.execute<{ d: string }>(sql`SELECT data->>'_duplicate' AS d FROM analytics_observations WHERE id = ${two.submissionId}`);
    expect(dup.rows[0]!.d).toBe("yes");

    // An edit of the first record is not a duplicate of the record it replaces.
    const edit = await ingestSubmission(deps, job({ ...p1, _uuid: randomUUID(), "meta/rootUuid": `uuid:${p1._uuid}`, "meta/deprecatedID": `uuid:${p1._uuid}` }), { form });
    expect(edit.duplicateOf).not.toBe(one.submissionId);
  });

  it("flags an outlier against the recent answers of the form", async () => {
    const form = await newForm("tOut", { rules: [{ field: "personnes", kind: "outlier", zscore: 3 }] });
    const fixed = { ...deps, now: () => new Date("2026-03-02T00:00:00Z") };
    clearOutlierStatsCache();
    const early = await ingestSubmission(fixed, job(submission("tOut", { personnes: 90 })), { form });
    // Fewer than 30 earlier answers: no judgement.
    expect((await stored(early.submissionId!)).quality_flags).not.toContain("outlier:personnes");
    for (let i = 0; i < 40; i++) await ingestSubmission(fixed, job(submission("tOut", { personnes: 3 + (i % 3) })), { form });
    clearOutlierStatsCache();
    const odd = await ingestSubmission(fixed, job(submission("tOut", { personnes: 200 })), { form });
    expect((await stored(odd.submissionId!)).quality_flags).toContain("outlier:personnes");
    const usual = await ingestSubmission(fixed, job(submission("tOut", { personnes: 4 })), { form });
    expect((await stored(usual.submissionId!)).quality_flags).not.toContain("outlier:personnes");
  });

  it("computes the metrics of earlier submissions when the form is reprocessed with a new configuration", async () => {
    const form = await newForm("tRepro");
    const a = await ingestSubmission(deps, job(submission("tRepro", { personnes: 2 })), { form });
    const b = await ingestSubmission(deps, job(submission("tRepro", { personnes: 2 })), { form });
    expect((await stored(b.submissionId!)).duplicate_of).toBeNull();
    await db.update(forms).set({ normalisation: { duplicateKey: ["personnes"], rules: [{ field: "personnes", kind: "range", min: 3 }] } }).where(eq(forms.id, form.id));
    expect(await reprocessForm(db, { countryId, formId: form.id })).toMatchObject({ processed: 2, errors: 0 });
    expect(await stored(a.submissionId!)).toMatchObject({ duplicate_of: null, completeness: 1 });
    const later = await stored(b.submissionId!);
    expect(later.duplicate_of).toBe(a.submissionId);
    expect(later.quality_flags).toEqual(expect.arrayContaining(["duplicate_suspected", "range:personnes"]));
    // Reprocessing again gives the same answer (no record becomes a duplicate of a later one).
    await reprocessForm(db, { countryId, formId: form.id });
    expect((await stored(a.submissionId!)).duplicate_of).toBeNull();
    expect((await stored(b.submissionId!)).duplicate_of).toBe(a.submissionId);
  });
});
