import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { forms, type Db, type FormRow, type SessionUser } from "@mdp/db";
import { INGESTION_QUEUES } from "@mdp/shared";
import { fieldCatalog, getForm, listRuns, updateForm } from "../src/admin";
import { backoffMinutes, dueCatchUps, inFormBackoff, isReconcileDue, runCatchUp, runReconcile } from "../src/catchup";
import { encryptSecret } from "../src/crypto";
import { readFileSync } from "node:fs";
import { envWebhookSecret, getConnectorView, isPlaceholderToken, rotateWebhookSecret, testConnection, updateConnector, verifyWebhookSecret } from "../src/connector";
import { recordFailure, recordSuccess } from "../src/failures";
import { discoverForms, syncFormSchema } from "../src/forms";
import {
  addUnitAlias, createSite, createUnit, geoCoverage, importBoundaries, importUnits, listBoundarySets, listUnitCodes, reassignSites,
} from "../src/geo-admin";
import { invalidateGeoIndex } from "../src/geo-resolve";
import { dropInbox, inboxTtlHours, purgeExpiredInbox, putInbox } from "../src/inbox";
import { ingestSubmission, type IngestDeps } from "../src/ingest";
import { getQuarantine, listQuarantine, resolveQuarantine, resolveQuarantineBulk } from "../src/quarantine";
import { UNPROTECTED_INBOX_PRIORITY } from "../src/queue";
import { reprocessForm } from "../src/reprocess";
import { processSubmissionJob } from "../src/jobs";
import { handleWebhook, MAX_BODY_BYTES } from "../src/webhook";
import {
  addAsset, alertCollector, closeDb, ctxOf, deployV2, describeDb, ensureCountry, fakeSender, makeAdmin, makeProject, openDb, seedReference,
  squareGeometry, startMockKobo, submission, type MockKobo,
} from "./helpers";

let db: Db;
let countryId: string;
let admin: SessionUser;
let ref: Record<string, string>;
let kobo: MockKobo;
let projectId: string;
const collector = alertCollector();
let deps: IngestDeps;

const count = async (q: ReturnType<typeof sql>) => Number((await db.execute<{ n: string }>(q)).rows[0]?.n);
const subs = (koboUuid: unknown) => count(sql`SELECT count(*) AS n FROM submissions WHERE kobo_uuid = ${koboUuid as string}`);

async function newForm(uid: string): Promise<FormRow> {
  const asset = addAsset(kobo, uid);
  await discoverForms(db, kobo.client(), countryId);
  const [form] = await db.select().from(forms).where(eq(forms.assetUid, uid));
  await db.update(forms).set({ projectId }).where(eq(forms.id, form!.id));
  await syncFormSchema(db, kobo.client(), form!);
  void asset;
  return (await db.select().from(forms).where(eq(forms.id, form!.id)))[0]!;
}
const job = (payload: Record<string, unknown>, source: "webhook" | "catchup" = "webhook") => ({ countryId, payload, receivedAt: new Date().toISOString(), source });

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return;
  db = openDb();
  countryId = await ensureCountry(db, "MG");
  admin = await makeAdmin(db, countryId);
  projectId = (await makeProject(db, countryId)).id;
  ref = await seedReference(db, countryId);
  kobo = await startMockKobo();
  deps = { db, alert: collector.sink, kobo: async () => kobo.client() };
});
afterAll(async () => {
  await kobo?.close();
  if (db) await closeDb(db);
});

describeDb("double delivery is idempotent on the KoBo UUID (R-KB-3, R-NF-8)", () => {
  it("stores one row whatever the number or the path of deliveries, raw payload intact", async () => {
    const form = await newForm("aDouble");
    const payload = submission("aDouble", { extra_raw: { nested: [1, 2, { z: "é" }] } });
    expect((await ingestSubmission(deps, job(payload), { form })).status).toBe("inserted");
    expect((await ingestSubmission(deps, job(payload), { form })).status).toBe("duplicate");
    expect((await ingestSubmission(deps, job(payload, "catchup"), { form })).status).toBe("duplicate");
    expect(await subs(payload._uuid)).toBe(1);
    expect(await count(sql`SELECT count(*) AS n FROM submission_keys WHERE kobo_uuid = ${payload._uuid as string}`)).toBe(1);
    const row = await db.execute<{ payload: unknown; received_via: string }>(sql`SELECT payload, received_via FROM submissions WHERE kobo_uuid = ${payload._uuid as string}`);
    expect(row.rows[0]!.payload).toEqual(JSON.parse(JSON.stringify(payload)));
    expect(row.rows[0]!.received_via).toBe("webhook");
  });

  it("survives concurrent deliveries of the same submission", async () => {
    const form = await newForm("aRace");
    const payload = submission("aRace");
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => ingestSubmission(deps, job(payload), { form })));
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<{ status: string }>).value.status);
    expect(ok.filter((s) => s === "inserted")).toHaveLength(1);
    expect(await subs(payload._uuid)).toBe(1);
  });

  it("keeps a submission with an uuid only in meta/instanceID, and rejects one without any", async () => {
    const form = await newForm("aMeta");
    const id = randomUUID();
    const p = submission("aMeta", { _uuid: undefined, "meta/instanceID": `uuid:${id}` });
    expect((await ingestSubmission(deps, job(p), { form })).status).toBe("inserted");
    expect(await subs(id)).toBe(1);
    const r = await ingestSubmission(deps, job({ foo: "bar" }), { form });
    expect(r).toMatchObject({ status: "rejected", reason: "invalid_payload" });
  });
});

describeDb("missed submissions are recovered by the catch-up (R-KB-3b)", () => {
  it("pulls what the webhook never delivered, without duplicating what it did", async () => {
    const form = await newForm("aCatch");
    const all = Array.from({ length: 5 }, () => submission("aCatch"));
    kobo.submissions.get("aCatch")!.push(...all);
    await ingestSubmission(deps, job(all[0]!), { form });
    await ingestSubmission(deps, job(all[1]!), { form });

    const first = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id });
    expect(first.forms[0]).toMatchObject({ fetched: 5, inserted: 3, duplicates: 2, failed: 0 });
    for (const s of all) expect(await subs(s._uuid)).toBe(1);

    const [after] = await db.select().from(forms).where(eq(forms.id, form.id));
    expect(after!.catchUpCursor).not.toBeNull();
    // A late arrival older than the cursor but inside the overlap window is still recovered.
    const late = submission("aCatch", { _submission_time: all[2]!._submission_time });
    kobo.submissions.get("aCatch")!.push(late);
    const second = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id });
    expect(second.forms[0]!.inserted).toBe(1);
    expect(await subs(late._uuid)).toBe(1);
    const third = await runCatchUp(deps, { countryId, formId: form.id, mode: "full", requestedBy: admin.id });
    expect(third.forms[0]).toMatchObject({ inserted: 0, failed: 0 });

    const runs = await listRuns(db, countryId, { formId: form.id, limit: 50, offset: 0 });
    expect(runs.items.some((r) => (r as { source: string; result: string }).source === "catchup" && (r as { result: string }).result === "success")).toBe(true);
  });

  it("does nothing when the connector is not configured, and reports an unreachable KoBo as a failure", async () => {
    const none = await runCatchUp({ ...deps, kobo: async () => null }, { countryId, mode: "incremental" });
    expect(none.skipped).toBe("not_configured");
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
    kobo.failWith = 503;
    await expect(runCatchUp(deps, { countryId, mode: "incremental", requestedBy: admin.id })).rejects.toMatchObject({ code: "server_error" });
    kobo.failWith = null;
    const view = await getConnectorView(db, countryId);
    expect(view.failureCount).toBeGreaterThan(0);
    expect(view.authStatus).toBe("error");
    await recordSuccess(db, { countryId });
  });
});

describeDb("form versioning keeps the history intact (R-KB-4)", () => {
  it("records a new version, archives the old one and leaves old submissions untouched", async () => {
    const form = await newForm("aVers");
    const asset = kobo.assets.get("aVers")!;
    const old = submission("aVers");
    await ingestSubmission(deps, job(old), { form });

    deployV2(asset);
    const sync = await syncFormSchema(db, kobo.client(), form);
    expect(sync).toMatchObject({ created: true, versionNumber: 2, koboVersionId: "v2" });
    expect(sync.changes).toMatchObject({ added: ["ethnie"], typeChanged: [{ path: "personnes", from: "integer", to: "text" }] });

    const fresh = (await db.select().from(forms).where(eq(forms.id, form.id)))[0]!;
    const next = submission("aVers", { __version__: "v2", personnes: "trois", ethnie: "x" });
    await ingestSubmission(deps, job(next), { form: fresh });

    const v = await getForm(db, countryId, form.id);
    expect(v!.versions.map((x) => [x.number, x.status, x.submissionCount])).toEqual([[2, "active", 1], [1, "archived", 1]]);
    expect(v!.versions.every((x) => x.dataKept)).toBe(true);
    const rows = await db.execute<{ kobo_version: string; version_number: number; payload: Record<string, unknown> }>(
      sql`SELECT s.kobo_version, v.version_number, s.payload FROM submissions s JOIN form_versions v ON v.id = s.form_version_id WHERE s.form_id = ${form.id} ORDER BY v.version_number`);
    expect(rows.rows.map((r) => [r.kobo_version, r.version_number])).toEqual([["v1", 1], ["v2", 2]]);
    expect(rows.rows[0]!.payload.personnes).toBe(3);

    const catalog = await fieldCatalog(db, countryId, form.id);
    const personnes = catalog.find((c) => c.path === "personnes")!;
    expect(personnes.typeConflict).toBe(true);
    expect(catalog.find((c) => c.path === "menage/age")!.inCurrentVersion).toBe(false);
    expect(catalog.find((c) => c.path === "ethnie")!.versions).toEqual([2]);

    // History is immutable and never deleted at the database level.
    await expect(db.execute(sql`UPDATE form_versions SET content = '{}'::jsonb WHERE form_id = ${form.id}`)).rejects.toThrow();
    await expect(db.execute(sql`DELETE FROM form_versions WHERE form_id = ${form.id}`)).rejects.toThrow();
    // Syncing an unchanged form is a no-op.
    expect((await syncFormSchema(db, kobo.client(), form)).created).toBe(false);
  });

  it("fetches the definition of an unknown older version found in a submission", async () => {
    const form = await newForm("aOld");
    const asset = kobo.assets.get("aOld")!;
    asset.versions.v0 = { ...asset.content, survey: (asset.content.survey ?? []).slice(0, 4) };
    await ingestSubmission(deps, job(submission("aOld", { __version__: "v0" })), { form });
    const v = await getForm(db, countryId, form.id);
    expect(v!.versions.map((x) => [x.koboVersionId, x.status])).toEqual(expect.arrayContaining([["v0", "archived"], ["v1", "active"]]));
    const exact = await db.execute<{ version_exact: boolean }>(sql`SELECT version_exact FROM submissions WHERE form_id = ${form.id}`);
    expect(exact.rows[0]!.version_exact).toBe(true);
  });

  it("flags the link as inexact when the version cannot be fetched, keeping the raw version string", async () => {
    const form = await newForm("aGhost");
    const p = submission("aGhost", { __version__: "vGHOST" });
    await ingestSubmission(deps, job(p), { form });
    const r = await db.execute<{ version_exact: boolean; kobo_version: string; form_version_id: string | null }>(sql`SELECT version_exact, kobo_version, form_version_id FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(r.rows[0]).toMatchObject({ version_exact: false, kobo_version: "vGHOST" });
    expect(r.rows[0]!.form_version_id).not.toBeNull();
  });
});

describeDb("unknown places are quarantined, never dropped or guessed (R-GEO-3)", () => {
  it("quarantines an unknown label, keeps the submission, and re-integrates it once mapped", async () => {
    const form = await newForm("aGeo");
    const mk = (commune: string) => submission("aGeo", { "lieu/commune": commune });
    const a = mk("Ambohimanarina Nord");
    const b = mk("AMBOHIMANARINA-NORD");
    expect((await ingestSubmission(deps, job(a), { form })).location).toBe("quarantined");
    await ingestSubmission(deps, job(b), { form });
    const rows = await db.execute<{ location_status: string; unit_id: string | null; payload: unknown }>(sql`SELECT location_status, unit_id, payload FROM submissions WHERE form_id = ${form.id}`);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((r) => r.location_status === "quarantined" && r.unit_id === null)).toBe(true);

    const list = await listQuarantine(db, countryId, { status: "open", projectId, limit: 50, offset: 0 });
    expect(list.items).toHaveLength(1);
    const entry = list.items[0]!;
    expect(entry.occurrences).toBe(2);
    expect(entry.suggestions?.[0]?.name).toBe("Ambohimanarina");
    const detail = await getQuarantine(db, countryId, entry.id);
    expect(detail!.sample).toHaveLength(2);

    await expect(resolveQuarantine(db, ctxOf(admin), entry.id, { unitId: ref.tana!, createAlias: true }, () => false)).rejects.toMatchObject({ code: "forbidden" });
    const res = await resolveQuarantine(db, ctxOf(admin), entry.id, { unitId: ref.ambohimanarina!, createAlias: true }, () => true);
    expect(res).toMatchObject({ reintegrated: 2, aliasCreated: true });
    const after = await db.execute<{ location_status: string; unit_id: string }>(sql`SELECT location_status, unit_id FROM submissions WHERE form_id = ${form.id}`);
    expect(after.rows.every((r) => r.location_status === "resolved" && r.unit_id === ref.ambohimanarina)).toBe(true);

    // The next occurrence resolves by itself and a different spelling resolves through the name variant.
    expect((await ingestSubmission(deps, job(mk("ambohimanarina nord")), { form })).location).toBe("resolved");
    invalidateGeoIndex(countryId);
    const variant = await ingestSubmission(deps, job(mk("Ambohimanarina-Nord")), { form });
    expect(variant.location).toBe("resolved");
    expect(await count(sql`SELECT count(*) AS n FROM location_quarantine WHERE country_id = ${countryId} AND status = 'open' AND location_key LIKE '%ambohimanarina nord'`)).toBe(0);
    const audit = await db.execute<{ action: string }>(sql`SELECT action FROM audit_events WHERE entity_id = ${entry.id}`);
    expect(audit.rows.map((r) => r.action)).toContain("quarantine.resolve");
  });

  it("treats a name shared by two units as ambiguous instead of picking one, and resolves it with the hierarchy", async () => {
    const form = await newForm("aAmbig");
    const p = submission("aAmbig", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": "Ambohimanarina" });
    expect((await ingestSubmission(deps, job(p), { form })).location).toBe("quarantined");
    const q = await db.execute<{ reason: string }>(sql`SELECT reason FROM location_quarantine WHERE country_id = ${countryId} AND location_key = 'ambohimanarina'`);
    expect(q.rows[0]!.reason).toBe("ambiguous");
    // With the full hierarchy the same commune name resolves to the right branch.
    const ok = await ingestSubmission(deps, job(submission("aAmbig")), { form });
    expect(ok.location).toBe("resolved");
    const unit = await db.execute<{ unit_id: string }>(sql`SELECT unit_id FROM submissions WHERE id = ${ok.submissionId!}`);
    expect(unit.rows[0]!.unit_id).toBe(ref.ambohimanarina);
    // A commune that exists only under another district is not re-parented.
    const wrong = await ingestSubmission(deps, job(submission("aAmbig", { "lieu/district": "Ambovombe Androy", "lieu/region": "analamanga" })), { form });
    expect(wrong.location).toBe("quarantined");
  });

  it("maps several spellings in one bulk action", async () => {
    const form = await newForm("aBulk");
    for (const c of ["Tana Ville", "Tananarive ville"]) await ingestSubmission(deps, job(submission("aBulk", { "lieu/district": c, "lieu/commune": undefined })), { form });
    const open = (await listQuarantine(db, countryId, { status: "open", projectId, limit: 50, offset: 0 })).items.filter((i) => /tana/.test(i.locationKey));
    expect(open).toHaveLength(2);
    const r = await resolveQuarantineBulk(db, ctxOf(admin), open.map((o) => o.id), { unitId: ref.tana!, createAlias: false }, () => true);
    expect(r.reintegrated).toBe(2);
  });

  it("keeps submissions without any place as 'missing' and never deletes quarantine rows", async () => {
    const form = await newForm("aNoPlace");
    const p = submission("aNoPlace", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": undefined });
    expect((await ingestSubmission(deps, job(p), { form })).location).toBe("missing");
    await expect(db.execute(sql`DELETE FROM location_quarantine`)).rejects.toThrow();
  });
});

describeDb("reference, boundaries and sites (R-GEO-1, R-GEO-2, R-GEO-4)", () => {
  it("imports units with codes and variants, attaches boundaries with source and vintage, locates sites by point in polygon", async () => {
    const imp = await importUnits(db, ctxOf(admin), {
      rows: [
        { level: "region", name: "Boeny", nationalCode: "R-BOE", iomCode: "MG-DTM-BOE", dhis2OrgUnitId: "DHIS2BOE0001", aliases: ["Boina"] },
        { level: "district", name: "Mahajanga I", nationalCode: "D-MJ1", parentCode: "R-BOE" },
        { level: "commune", name: "Mahajanga Be", nationalCode: "C-MJB", parentCode: "D-MJ1" },
        { level: "commune", name: "Orphan", nationalCode: "C-ORP", parentCode: "D-NOPE" },
      ],
    });
    expect(imp).toMatchObject({ created: 3, updated: 0, aliasesAdded: 1 });
    expect(imp.errors).toEqual([{ row: 4, message: expect.stringContaining("not found") }]);
    // Same values: counted unchanged, nothing written; a renamed row is an update.
    expect(await importUnits(db, ctxOf(admin), { rows: [{ level: "region", name: "Boeny", nationalCode: "R-BOE" }] })).toMatchObject({ updated: 0, unchanged: 1 });
    expect((await importUnits(db, ctxOf(admin), { rows: [{ level: "region", name: "Boeny Region", nationalCode: "R-BOE" }] })).updated).toBe(1);
    await importUnits(db, ctxOf(admin), { rows: [{ level: "region", name: "Boeny", nationalCode: "R-BOE" }] });

    const b = await importBoundaries(db, ctxOf(admin), {
      name: "Synthetic communes", source: "Synthetic test file", vintage: "2026", level: "commune", codeProperty: "pcode", makeCurrent: true,
      features: [
        { type: "Feature", properties: { pcode: "C-MJB" }, geometry: squareGeometry(46, -16, 47, -15) as never },
        { type: "Feature", properties: { pcode: "C-UNKNOWN" }, geometry: squareGeometry(0, 0, 1, 1) as never },
      ],
    });
    expect(b).toMatchObject({ attached: 1, unmatchedCodes: ["C-UNKNOWN"] });
    const sets = await listBoundarySets(db, countryId);
    expect(sets[0]).toMatchObject({ source: "Synthetic test file", vintage: "2026", isCurrent: true, units: 1 });

    const inside = await createSite(db, ctxOf(admin), { code: "S-IN", name: "Port de Mahajanga", type: "point_of_entry", latitude: -15.5, longitude: 46.5 });
    expect(inside).toMatchObject({ unitAssignment: "auto", unitName: "Mahajanga Be" });
    const outside = await createSite(db, ctxOf(admin), { code: "S-OUT", name: "Hors limites", type: "flow_monitoring_point", latitude: -10, longitude: 40 });
    expect(outside).toMatchObject({ unitId: null, unitAssignment: "none" });
    const manual = await createSite(db, ctxOf(admin), { code: "S-MAN", name: "Rattache a la main", type: "other", latitude: -10, longitude: 40, unitId: ref.tana! });
    expect(manual.unitAssignment).toBe("manual");
    expect(await reassignSites(db, countryId)).toBe(0);
    await expect(createSite(db, ctxOf(admin), { code: "S-IN", name: "dup", latitude: 0, longitude: 0, type: "other" })).rejects.toMatchObject({ code: "conflict" });
    await expect(db.execute(sql`DELETE FROM admin_units WHERE national_code = 'R-BOE'`)).rejects.toThrow();
    await expect(createUnit(db, ctxOf(admin), { level: "commune", parentId: ref.analamanga!, name: "Bad parent", aliases: [] })).rejects.toThrow();
  });

  it("resolves a submission from its GPS point, and a site code to its unit", async () => {
    const form = await newForm("aGps");
    await db.update(forms).set({ normalisation: { place: { siteField: "site_code" } } }).where(eq(forms.id, form.id));
    const f = (await db.select().from(forms).where(eq(forms.id, form.id)))[0]!;
    invalidateGeoIndex(countryId);
    const byPoint = submission("aGps", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": undefined, gps: "-15.4 46.2 0 3" });
    const r = await ingestSubmission(deps, job(byPoint), { form: f });
    expect(r.location).toBe("resolved");
    const row = await db.execute<{ unit_level: string; unit_id: string }>(sql`SELECT unit_level, unit_id FROM submissions WHERE id = ${r.submissionId!}`);
    expect(row.rows[0]!.unit_level).toBe("commune");
    // Point outside every polygon and no label: quarantined as outside_boundaries.
    const out = await ingestSubmission(deps, job(submission("aGps", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": undefined, gps: "-30 10 0 1" })), { form: f });
    expect(out.location).toBe("quarantined");
    // Site code gives a site and its unit when no place label is provided.
    const bySite = await ingestSubmission(deps, job(submission("aGps", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": undefined, site_code: "s-in" })), { form: f });
    expect(bySite.location).toBe("resolved");
    const sr = await db.execute<{ site_id: string | null }>(sql`SELECT site_id FROM submissions WHERE id = ${bySite.submissionId!}`);
    expect(sr.rows[0]!.site_id).not.toBeNull();
  });

  it("adds a name variant used by later imports", async () => {
    await addUnitAlias(db, ctxOf(admin), ref.ambovombe!, "Ambovombe-Androy");
    await expect(addUnitAlias(db, ctxOf(admin), ref.ambovombe!, "ambovombe androy")).rejects.toMatchObject({ code: "conflict" });
  });

  it("previews an import without keeping anything, then applies exactly what the dry run announced", async () => {
    const units = () => count(sql`SELECT count(*) AS n FROM admin_units WHERE country_id = ${countryId}`);
    const audits = () => count(sql`SELECT count(*) AS n FROM audit_events WHERE action = 'geo.units.import'`);
    const before = { units: await units(), audits: await audits() };
    const rows = {
      rows: [
        { level: "region" as const, name: "Sofia", nationalCode: "R-SOF" },
        { level: "district" as const, name: "Analalava", nationalCode: "D-ANL", parentCode: "R-SOF" },
        { level: "district" as const, name: "Nowhere", nationalCode: "D-NOW", parentCode: "R-NOPE" },
      ],
    };
    const dry = await importUnits(db, ctxOf(admin), rows, { dryRun: true });
    expect(dry).toMatchObject({ created: 2, updated: 0, unchanged: 0, dryRun: true });
    expect(dry.errors).toEqual([{ row: 3, message: expect.stringContaining("not found") }]);
    expect(await units()).toBe(before.units);
    expect(await audits()).toBe(before.audits);
    const real = await importUnits(db, ctxOf(admin), rows);
    expect(real).toMatchObject({ created: dry.created, updated: dry.updated, unchanged: dry.unchanged, dryRun: false });
    expect(await units()).toBe(before.units + 2);
    expect(await audits()).toBe(before.audits + 1);
  });

  it("appends boundary chunks to one set, and reports coverage and codes", async () => {
    await importUnits(db, ctxOf(admin), {
      rows: [
        { level: "region", name: "Chunk A", nationalCode: "R-CHA" },
        { level: "region", name: "Chunk B", nationalCode: "R-CHB" },
      ],
    });
    const meta = { name: "Chunked regions", source: "Synthetic test file", vintage: "2026", level: "region" as const, codeProperty: "pcode", makeCurrent: true };
    const first = await importBoundaries(db, ctxOf(admin), {
      ...meta, features: [{ type: "Feature", properties: { pcode: "R-CHA" }, geometry: squareGeometry(10, 10, 11, 11) as never }],
    });
    const second = await importBoundaries(
      db, ctxOf(admin),
      { ...meta, features: [{ type: "Feature", properties: { pcode: "R-CHB" }, geometry: squareGeometry(12, 12, 13, 13) as never }] },
      { appendTo: first.boundarySetId },
    );
    expect(second).toMatchObject({ boundarySetId: first.boundarySetId, attached: 1, unmatchedCodes: [] });
    const set = (await listBoundarySets(db, countryId)).find((s) => s.id === first.boundarySetId);
    expect(set).toMatchObject({ isCurrent: true, units: 2 });
    await expect(
      importBoundaries(db, ctxOf(admin), { ...meta, features: [{ type: "Feature", properties: { pcode: "R-CHB" }, geometry: squareGeometry(0, 0, 1, 1) as never }] }, { appendTo: randomUUID() }),
    ).rejects.toMatchObject({ code: "not_found" });

    const codes = await listUnitCodes(db, countryId, "region");
    expect(codes.find((c) => c.code === "R-CHA")).toMatchObject({ level: "region", name: "Chunk A", hasBoundary: true });
    expect(codes.every((c) => c.level === "region")).toBe(true);

    const cov = await geoCoverage(db, countryId);
    const region = cov.levels.find((l) => l.level === "region")!;
    expect(region.withBoundary).toBeGreaterThanOrEqual(2);
    expect(region.withoutBoundary).toBe(region.active - region.withBoundary);
    expect(cov.levels.map((l) => l.level)).toEqual(["region", "district", "commune"]);
    expect(cov.sites.withoutUnit).toBeGreaterThanOrEqual(1);
    expect(cov.currentBoundarySet).toMatchObject({ id: first.boundarySetId, source: "Synthetic test file" });
  });
});

describeDb("normalisation errors never lose data (R-KB-5)", () => {
  it("stores the raw submission with status 'error' and repairs it by reprocessing", async () => {
    const form = await newForm("aNorm");
    await db.update(forms).set({ normalisation: { time: { timezone: "Not/AZone" } } }).where(eq(forms.id, form.id));
    const broken = (await db.select().from(forms).where(eq(forms.id, form.id)))[0]!;
    const p = submission("aNorm");
    expect((await ingestSubmission(deps, job(p), { form: broken })).status).toBe("inserted");
    const bad = await db.execute<{ normalisation_status: string; payload: unknown; event_date: string | null }>(sql`SELECT normalisation_status, payload, event_date FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(bad.rows[0]).toMatchObject({ normalisation_status: "error", event_date: null });
    expect((bad.rows[0]!.payload as { _uuid: string })._uuid).toBe(p._uuid);

    await db.update(forms).set({ normalisation: { time: { timezone: "Indian/Antananarivo" } } }).where(eq(forms.id, form.id));
    expect(await reprocessForm(db, { countryId, formId: form.id })).toEqual({ processed: 1, errors: 0 });
    const ok = await db.execute<{ normalisation_status: string; event_date: string; subject_count: number }>(sql`SELECT normalisation_status, event_date::text, subject_count FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(ok.rows[0]).toMatchObject({ normalisation_status: "ok", event_date: "2026-03-01", subject_count: 1 });
  });
});

describeDb("failure journal and alert after N consecutive failures (R-KB-6)", () => {
  it("alerts once per streak and re-arms after a success", async () => {
    const form = await newForm("aFail");
    await updateConnector(db, ctxOf(admin), { alertAfterFailures: 3, alertRecipients: ["ops@example.test"] });
    collector.alerts.length = 0;
    await recordFailure(db, collector.sink, { countryId, formId: form.id, error: "boom 1" });
    await recordFailure(db, collector.sink, { countryId, formId: form.id, error: "boom 2" });
    expect(collector.alerts).toHaveLength(0);
    await recordFailure(db, collector.sink, { countryId, formId: form.id, error: "boom 3" });
    expect(collector.alerts).toHaveLength(1);
    expect(collector.alerts[0]).toMatchObject({ kind: "ingestion.failure", to: ["ops@example.test"], consecutiveFailures: 3 });
    await recordFailure(db, collector.sink, { countryId, formId: form.id, error: "boom 4" });
    expect(collector.alerts).toHaveLength(1);
    await recordSuccess(db, { countryId, formId: form.id });
    for (let i = 0; i < 3; i++) await recordFailure(db, collector.sink, { countryId, formId: form.id, error: `again ${i}` });
    expect(collector.alerts).toHaveLength(2);
    const runs = await listRuns(db, countryId, { formId: form.id, result: "alert", limit: 10, offset: 0 });
    expect(runs.total).toBe(2);
  });

  it("logs a failing delivery with its retry count and counts only the exhausted attempt in the streak", async () => {
    const form = await newForm("aRetry");
    const p = submission("aRetry");
    const broken: IngestDeps = { ...deps, db: new Proxy(db, { get: (t, k, r) => (k === "transaction" ? () => Promise.reject(new Error("db down")) : Reflect.get(t, k, r)) }) as Db };
    await expect(ingestSubmission(broken, job(p), { form, retryCount: 2 })).rejects.toThrow("db down");
    const [f1] = await db.select().from(forms).where(eq(forms.id, form.id));
    expect(f1!.consecutiveFailures).toBe(0);
    await expect(ingestSubmission(broken, job(p), { form, retryCount: 5, finalAttempt: true })).rejects.toThrow("db down");
    const [f2] = await db.select().from(forms).where(eq(forms.id, form.id));
    expect(f2!.consecutiveFailures).toBe(1);
    const runs = await listRuns(db, countryId, { formId: form.id, failuresOnly: true, limit: 10, offset: 0 });
    expect(runs.items.map((r) => (r as { retryCount: number }).retryCount)).toEqual([5, 2]);
    expect(await subs(p._uuid)).toBe(0);
    await ingestSubmission(deps, job(p), { form });
    expect(await subs(p._uuid)).toBe(1);
  });
});

describeDb("webhook receiver (R-KB-3a)", () => {
  let secret: string;
  const req = (body: unknown, headers: Record<string, string> = {}, url = "http://localhost/api/ingestion/webhook") =>
    new Request(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7", ...headers } });

  beforeAll(async () => {
    if (!db) return;
    secret = (await rotateWebhookSecret(db, ctxOf(admin))).secret;
    await db.execute(sql`DELETE FROM rate_limits`);
  });

  it("refuses a missing or wrong secret, accepts the right one in a header, and queues one job", async () => {
    const { sender, sent } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 1000 } };
    const p = submission("aHook");
    expect((await handleWebhook(req(p), options)).status).toBe(401);
    expect((await handleWebhook(req(p, { "x-mdp-webhook-secret": "wrong" }), options)).status).toBe(401);
    expect(sent).toHaveLength(0);
    const t0 = Date.now();
    const ok = await handleWebhook(req(p, { "x-mdp-webhook-secret": secret }, "http://localhost/api/ingestion/webhook?asset=aHook"), options);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ status: "accepted", duplicate: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: INGESTION_QUEUES.submission, singletonKey: p._uuid, data: { source: "webhook", assetUid: "aHook" } });
    // The job carries a reference to the inbox row, never the raw body (personal data stays out of pg-boss, 0078).
    expect(sent[0]!.data.payload).toBeUndefined();
    expect(JSON.stringify(sent[0]!.data)).not.toContain(p._uuid as string);
    expect(JSON.stringify(sent[0]!.data)).not.toContain("analamanga");
    const inboxOf = async (uuid: unknown) => count(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE kobo_uuid = ${uuid as string}::uuid`);
    expect(await inboxOf(p._uuid)).toBe(1);
    const again = await handleWebhook(req(p, { authorization: `Bearer ${secret}` }), options);
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ status: "accepted", duplicate: true });
    expect(sent).toHaveLength(1);
    // The duplicate's own copy is dropped at once.
    expect(await inboxOf(p._uuid)).toBe(1);
  });

  it("processes a queued reference from the inbox and deletes the raw body afterwards", async () => {
    const { sender, sent } = fakeSender();
    const form = await newForm(`aInbox${randomUUID().slice(0, 6)}`);
    const p = submission(form.assetUid);
    const res = await handleWebhook(req(p, { "x-mdp-webhook-secret": secret }, `http://localhost/api/ingestion/webhook?asset=${form.assetUid}`), { db, sender: async () => sender, options: { rateLimitMax: 1000 } });
    expect(res.status).toBe(202);
    const data = sent[0]!.data as { inboxId: string; countryId: string; receivedAt: string; source: "webhook"; assetUid: string };
    expect(data.inboxId).toMatch(/^[0-9a-f-]{36}$/);
    await processSubmissionJob(deps, data, { retryCount: 0, finalAttempt: false });
    expect(await subs(p._uuid)).toBe(1);
    expect(await count(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE id = ${data.inboxId}::uuid`)).toBe(0);
    // Already processed (or erased, or expired): skipped without error; the catch-up recovers what KoBo still holds.
    await expect(processSubmissionJob(deps, data, { retryCount: 1, finalAttempt: false })).resolves.toBeUndefined();
    // A job queued before 0078 still carries the payload itself.
    const legacy = submission(form.assetUid);
    await processSubmissionJob(deps, job(legacy), { retryCount: 0, finalAttempt: false });
    expect(await subs(legacy._uuid)).toBe(1);
  });

  it("applies the form's exclusion before the body reaches the inbox, so no personal data waits there (ADR-0027)", async () => {
    const { sender, sent } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 1000 } };
    const form = await newForm(`aInboxPii${randomUUID().slice(0, 6)}`);
    await db
      .update(forms)
      .set({ normalisation: { excludeFields: ["nom", "menage/prenom"], geopointPrecision: 3, place: { geopointField: "gps" } } })
      .where(eq(forms.id, form.id));
    const p = submission(form.assetUid, {
      nom: "Synthetic Inbox Person", "contact/ville": "Toliara", gps: "-18.123456 47.654321 1200 5",
      menage: [{ "menage/prenom": "Synthetic Inbox Child", "menage/age": 7 }],
    });
    const res = await handleWebhook(req(p, { "x-mdp-webhook-secret": secret }, `http://localhost/api/ingestion/webhook?asset=${form.assetUid}`), options);
    expect(res.status).toBe(202);
    const row = (
      await db.execute<{ payload: Record<string, unknown>; raw: boolean; form_id: string | null; expires_at: Date }>(
        sql`SELECT payload, raw_personal_data_possible AS raw, form_id, expires_at FROM ingestion_inbox WHERE kobo_uuid = ${p._uuid as string}::uuid`,
      )
    ).rows[0]!;
    expect(JSON.stringify(row.payload)).not.toContain("Synthetic Inbox");
    // What the version match, the supersession and the reprocessing need is kept; coordinates are coarsened.
    expect(row.payload).toMatchObject({ _uuid: p._uuid, _id: p._id, __version__: "v1", _submission_time: p._submission_time, "contact/ville": "Toliara", gps: "-18.123 47.654 1200 5", menage: [{ "menage/age": 7 }] });
    expect(row).toMatchObject({ raw: false, form_id: form.id });
    // Fallback life of the row: INBOX_FALLBACK_TTL_HOURS, 48 h unless set.
    const hours = (new Date(row.expires_at).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(47.5);
    expect(hours).toBeLessThanOrEqual(48.1);
    // Nothing personal in the pg-boss job either, and no priority boost for a protected body.
    expect(JSON.stringify(sent[0]!.data)).not.toContain("Synthetic Inbox");
    expect(sent[0]!.priority).toBeUndefined();
    await processSubmissionJob(deps, sent[0]!.data as unknown as { inboxId: string; countryId: string; receivedAt: string; source: "webhook" }, { retryCount: 0, finalAttempt: false });
    const stored = await db.execute<{ payload: Record<string, unknown> }>(sql`SELECT payload FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(JSON.stringify(stored.rows[0]!.payload)).not.toContain("Synthetic Inbox");
    expect(stored.rows[0]!.payload).toMatchObject({ "contact/ville": "Toliara", gps: "-18.123 47.654 1200 5" });
  });

  it("stores a body it cannot protect as received, flagged and queued first: unknown form, or form not mapped yet", async () => {
    const { sender, sent } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 1000 } };
    const rowOf = async (uuid: unknown) =>
      (await db.execute<{ raw: boolean; form_id: string | null; payload: Record<string, unknown> }>(sql`SELECT raw_personal_data_possible AS raw, form_id, payload FROM ingestion_inbox WHERE kobo_uuid = ${uuid as string}::uuid`)).rows[0]!;
    // Unknown asset: nothing to apply, the worker will discover the form.
    const unknown = submission(`aNeverSeen${randomUUID().slice(0, 6)}`, { nom: "Synthetic Unmapped Person" });
    expect((await handleWebhook(req(unknown, { "x-mdp-webhook-secret": secret }), options)).status).toBe(202);
    expect(await rowOf(unknown._uuid)).toMatchObject({ raw: true, form_id: null, payload: { nom: "Synthetic Unmapped Person" } });
    expect(sent[0]!.priority).toBe(UNPROTECTED_INBOX_PRIORITY);
    // Known but not mapped to a project: its exclusion list has not been validated, the body is stored as received.
    const uid = `aUnmapped${randomUUID().slice(0, 6)}`;
    addAsset(kobo, uid);
    await discoverForms(db, kobo.client(), countryId);
    const [unmapped] = await db.select().from(forms).where(eq(forms.assetUid, uid));
    await db.update(forms).set({ normalisation: { excludeFields: ["nom"] } }).where(eq(forms.id, unmapped!.id));
    const p = submission(uid, { nom: "Synthetic Unmapped Person" });
    expect((await handleWebhook(req(p, { "x-mdp-webhook-secret": secret }, `http://localhost/api/ingestion/webhook?asset=${uid}`), options)).status).toBe(202);
    expect(await rowOf(p._uuid)).toMatchObject({ raw: true, form_id: unmapped!.id, payload: { nom: "Synthetic Unmapped Person" } });
    expect(sent[1]!.priority).toBe(UNPROTECTED_INBOX_PRIORITY);
    // The ingestion still applies the exclusion list of the form when it stores the submission.
    await processSubmissionJob(deps, sent[1]!.data as unknown as { inboxId: string; countryId: string; receivedAt: string; source: "webhook" }, { retryCount: 0, finalAttempt: false });
    const stored = await db.execute<{ payload: Record<string, unknown> }>(sql`SELECT payload FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(stored.rows[0]!.payload).not.toHaveProperty("nom");
    await db.execute(sql`DELETE FROM ingestion_inbox WHERE kobo_uuid = ${unknown._uuid as string}::uuid`);
  });

  it("deletes inbox rows past their fallback life (INBOX_FALLBACK_TTL_HOURS) and reads the delay from the environment", async () => {
    expect(inboxTtlHours({})).toBe(48);
    expect(inboxTtlHours({ INBOX_FALLBACK_TTL_HOURS: "" })).toBe(48);
    expect(inboxTtlHours({ INBOX_FALLBACK_TTL_HOURS: "72" })).toBe(72);
    expect(() => inboxTtlHours({ INBOX_FALLBACK_TTL_HOURS: "0" })).toThrow(/INBOX_FALLBACK_TTL_HOURS/);
    expect(() => inboxTtlHours({ INBOX_FALLBACK_TTL_HOURS: "999" })).toThrow(/INBOX_FALLBACK_TTL_HOURS/);
    const soon = await putInbox(db, { countryId, koboUuid: randomUUID(), payload: { _uuid: "x" }, ttlHours: 1, rawPersonalDataPossible: true });
    const later = await putInbox(db, { countryId, koboUuid: randomUUID(), payload: { _uuid: "y" }, ttlHours: 6 });
    // One hour has not passed yet: nothing to do.
    expect((await purgeExpiredInbox(db, new Date(Date.now() + 30 * 60_000))).deleted).toBe(0);
    const swept = await purgeExpiredInbox(db, new Date(Date.now() + 2 * 3_600_000));
    expect(swept).toEqual({ deleted: 1, rawPersonalDataPossible: 1 });
    expect(await count(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE id = ${soon}::uuid`)).toBe(0);
    expect(await count(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE id = ${later}::uuid`)).toBe(1);
    await dropInbox(db, later);
  });

  it("validates the body", async () => {
    const { sender } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 1000 } };
    const h = { "x-mdp-webhook-secret": secret };
    expect((await handleWebhook(req("{not json", h), options)).status).toBe(400);
    expect((await handleWebhook(req([1], h), options)).status).toBe(400);
    expect((await handleWebhook(req({ no: "uuid" }, h), options)).status).toBe(422);
    expect((await handleWebhook(new Request("http://localhost/x", { method: "GET" }), options)).status).toBe(405);
    expect((await handleWebhook(req("x".repeat(2 * 1024 * 1024 + 10), h), options)).status).toBe(413);
  });

  it("bounds the body in bytes, whatever Content-Length says (B9)", async () => {
    const { sender, sent } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 1000 } };
    const headers = { "content-type": "application/json", "x-forwarded-for": "198.51.100.8", "x-mdp-webhook-secret": secret };
    const streamOf = (chunks: number, size: number) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < chunks; i++) c.enqueue(new Uint8Array(size).fill(0x78));
          c.close();
        },
      });
    const post = (body: NonNullable<RequestInit["body"]>, extra: Record<string, string> = {}) =>
      new Request("http://localhost/api/ingestion/webhook", { method: "POST", body, headers: { ...headers, ...extra }, duplex: "half" } as RequestInit);

    // Chunked body without Content-Length, above the cap: refused once the cap is crossed, never buffered whole.
    const chunked = await handleWebhook(post(streamOf(MAX_BODY_BYTES / 1024 + 1, 1024)), options);
    expect(chunked.status).toBe(413);
    expect(await chunked.json()).toMatchObject({ error: { code: "payload_too_large" } });

    // A Content-Length that under-declares the real size does not bypass the cap.
    const lying = await handleWebhook(post(streamOf(MAX_BODY_BYTES / 1024 + 1, 1024), { "content-length": "10" }), options);
    expect(lying.status).toBe(413);

    // Multi-byte characters: 2 MiB of "é" is 4 MiB on the wire even though `text.length` stays below the cap.
    const multiByte = await handleWebhook(post("é".repeat(MAX_BODY_BYTES / 2 + 16)), options);
    expect(multiByte.status).toBe(413);

    // A multi-byte JSON body just under the byte cap goes through the usual checks (here: no valid _uuid, 422).
    const padding = "é".repeat((MAX_BODY_BYTES - 64) / 2);
    const justUnder = JSON.stringify({ note: padding });
    expect(new TextEncoder().encode(justUnder).byteLength).toBeLessThanOrEqual(MAX_BODY_BYTES);
    expect((await handleWebhook(post(justUnder), options)).status).toBe(422);
    expect(sent).toHaveLength(0);
  });

  it("rate limits per client", async () => {
    const { sender } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 2, rateLimitWindowSeconds: 60 } };
    const h = { "x-mdp-webhook-secret": secret, "x-forwarded-for": "198.51.100.99" };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await handleWebhook(req(submission("aHook"), h), options)).status);
    expect(statuses).toEqual([202, 202, 429, 429]);
  });

  it("never accepts a placeholder environment secret, and refuses the environment secret once one is generated", async () => {
    const saved = process.env.KOBO_WEBHOOK_SECRET;
    const stored = await db.execute<{ h: string | null; l: string | null }>(sql`SELECT webhook_secret_hash AS h, webhook_secret_last4 AS l FROM kobo_connectors WHERE country_id = ${countryId}`);
    try {
      await db.execute(sql`UPDATE kobo_connectors SET webhook_secret_hash = NULL, webhook_secret_last4 = NULL WHERE country_id = ${countryId}`);
      for (const placeholder of ["not-configured", "changeme", "", "short-secret"]) {
        process.env.KOBO_WEBHOOK_SECRET = placeholder;
        expect(envWebhookSecret()).toBeNull();
        expect(await verifyWebhookSecret(db, countryId, placeholder)).toBe(false);
      }
      expect(await getConnectorView(db, countryId)).toMatchObject({ webhookSecretSet: false, webhookSecretSource: "none" });
      process.env.KOBO_WEBHOOK_SECRET = "env-bootstrap-secret-0123456789";
      expect(await verifyWebhookSecret(db, countryId, "env-bootstrap-secret-0123456789")).toBe(true);
      expect(await getConnectorView(db, countryId)).toMatchObject({ webhookSecretSet: true, webhookSecretSource: "environment", webhookSecretLast4: null });
      const generated = (await rotateWebhookSecret(db, ctxOf(admin))).secret;
      expect(await verifyWebhookSecret(db, countryId, generated)).toBe(true);
      expect(await verifyWebhookSecret(db, countryId, "env-bootstrap-secret-0123456789")).toBe(false);
      expect(await getConnectorView(db, countryId)).toMatchObject({ webhookSecretSource: "database", webhookSecretLast4: generated.slice(-4) });
    } finally {
      if (saved === undefined) delete process.env.KOBO_WEBHOOK_SECRET;
      else process.env.KOBO_WEBHOOK_SECRET = saved;
      await db.execute(sql`UPDATE kobo_connectors SET webhook_secret_hash = ${stored.rows[0]?.h ?? null}, webhook_secret_last4 = ${stored.rows[0]?.l ?? null} WHERE country_id = ${countryId}`);
    }
  });

  it("answers 503 within 2 seconds when the queue does not respond, so KoBo retries", async () => {
    const hang = { send: () => new Promise<string | null>(() => undefined) };
    const t0 = Date.now();
    const res = await handleWebhook(req(submission("aHook"), { "x-mdp-webhook-secret": secret, "x-forwarded-for": "198.51.100.50" }), { db, sender: async () => hang, options: { rateLimitMax: 1000 } });
    expect(res.status).toBe(503);
    expect(Date.now() - t0).toBeLessThan(2500);
  });
});

describeDb("connector configuration (R-KB-8, R-NF-10)", () => {
  it("stores the token encrypted, never returns it, tests the connection and audits without the secret", async () => {
    const view = await updateConnector(db, ctxOf(admin), { baseUrl: `${kobo.url}/`, token: kobo.token, catchUpIntervalMin: 10 });
    expect(view).toMatchObject({ configured: true, source: "database", baseUrl: kobo.url, tokenLast4: kobo.token.slice(-4), catchUpIntervalMin: 10 });
    expect(JSON.stringify(view)).not.toContain(kobo.token);
    const raw = await db.execute<{ token_encrypted: string }>(sql`SELECT token_encrypted FROM kobo_connectors WHERE country_id = ${countryId}`);
    expect(raw.rows[0]!.token_encrypted).not.toContain(kobo.token);
    expect(await testConnection(db, countryId)).toMatchObject({ ok: true, status: "ok" });
    await updateConnector(db, ctxOf(admin), { token: "another-wrong-token" });
    expect(await testConnection(db, countryId)).toMatchObject({ ok: false, status: "unauthorized", code: "unauthorized" });
    const audits = await db.execute<{ new_value: unknown; previous_value: unknown }>(sql`SELECT new_value, previous_value FROM audit_events WHERE action = 'connector.update'`);
    expect(JSON.stringify(audits.rows)).not.toContain(kobo.token);
    expect(JSON.stringify(audits.rows)).not.toContain("another-wrong-token");
    await updateConnector(db, ctxOf(admin), { token: kobo.token });
    expect(await testConnection(db, countryId)).toMatchObject({ ok: true });
  });

  it("binds the stored token to the server origin: another origin needs a new token in the same request", async () => {
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
    const other = kobo.url.replace("127.0.0.1", "localhost");
    await expect(updateConnector(db, ctxOf(admin), { baseUrl: other })).rejects.toMatchObject({ code: "credentials_required", status: 422 });
    // Same origin, another path: the token stays.
    await expect(updateConnector(db, ctxOf(admin), { baseUrl: `${kobo.url}/kobo` })).resolves.toMatchObject({ baseUrl: `${kobo.url}/kobo` });
    // New origin with a new token in the same request: accepted.
    await expect(updateConnector(db, ctxOf(admin), { baseUrl: other, token: kobo.token })).resolves.toMatchObject({ baseUrl: other });
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
  });

  it("refuses a private or plain-http server URL unless the environment allows it (ADR-0022)", async () => {
    const saved = { insecure: process.env.ALLOW_INSECURE_OUTBOUND, hosts: process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS };
    try {
      process.env.ALLOW_INSECURE_OUTBOUND = "false";
      await expect(updateConnector(db, ctxOf(admin), { baseUrl: "http://kobo.example.org", token: kobo.token })).rejects.toMatchObject({ code: "outbound_refused", status: 422 });
      process.env.ALLOW_INSECURE_OUTBOUND = "true";
      process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS = "";
      await expect(updateConnector(db, ctxOf(admin), { baseUrl: "https://169.254.169.254", token: kobo.token })).rejects.toMatchObject({ code: "outbound_refused" });
      // A stored URL that the rules refuse surfaces as a connector error, without any network call.
      expect(await testConnection(db, countryId)).toMatchObject({ ok: false, status: "error", code: "refused" });
    } finally {
      const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
      restore("ALLOW_INSECURE_OUTBOUND", saved.insecure);
      restore("OUTBOUND_ALLOWED_PRIVATE_HOSTS", saved.hosts);
    }
    expect(await testConnection(db, countryId)).toMatchObject({ ok: true });
  });
});

describeDb("form mapping (R-KB-1)", () => {
  it("discovers forms, maps one to a project under authorisation, and moves earlier data with it", async () => {
    addAsset(kobo, "aMap", "Mapped later");
    const r = await discoverForms(db, kobo.client(), countryId);
    expect(r.total).toBeGreaterThan(0);
    const [form] = await db.select().from(forms).where(eq(forms.assetUid, "aMap"));
    expect(form!.projectId).toBeNull();
    // Data arriving before the mapping is stored, not dropped.
    const p = submission("aMap");
    await ingestSubmission(deps, job(p), { form: form! });
    const seen: (string | null)[] = [];
    const view = await updateForm(db, ctxOf(admin), form!.id, { projectId, attachmentsPolicy: "copy" }, (id) => void seen.push(id));
    expect(view).toMatchObject({ projectId, attachmentsPolicy: "copy" });
    expect(seen).toEqual([null, projectId]);
    const row = await db.execute<{ project_id: string }>(sql`SELECT project_id FROM submissions WHERE kobo_uuid = ${p._uuid as string}`);
    expect(row.rows[0]!.project_id).toBe(projectId);
    await expect(updateForm(db, ctxOf(admin), form!.id, { projectId: null }, () => { throw Object.assign(new Error("no"), { code: "forbidden" }); })).rejects.toThrow("no");
    expect((await getForm(db, countryId, form!.id))!.projectId).toBe(projectId);
    const audit = await db.execute<{ action: string }>(sql`SELECT action FROM audit_events WHERE entity_id = ${form!.id}`);
    expect(audit.rows.map((a) => a.action)).toContain("form.map");
  });
});

describeDb("unconfigured connector and failure storms", () => {
  const reset = () => db.execute(sql`DELETE FROM kobo_connectors WHERE country_id = ${countryId}`);
  const journal = () => count(sql`SELECT count(*) AS n FROM ingestion_logs WHERE country_id = ${countryId} AND source IN ('catchup', 'connector')`);

  it("treats an empty, placeholder or never verified token as not_configured: no call, no journal, no alert", async () => {
    expect(["", "  ", "not-configured", "Not_Configured", "changeme"].every(isPlaceholderToken)).toBe(true);
    expect(isPlaceholderToken("a1b2c3d4e5f6")).toBe(false);
    await reset();
    collector.alerts.length = 0;
    const calls = kobo.requests.length;
    const before = await journal();

    expect(await getConnectorView(db, countryId)).toMatchObject({ status: "not_configured", configured: false, failureCount: 0, lastError: null });
    await db.execute(sql`INSERT INTO kobo_connectors (country_id, base_url, token_encrypted, auth_status, consecutive_failures, last_error)
      VALUES (${countryId}, ${kobo.url}, ${encryptSecret("not-configured")}, 'error', 5549, 'KoBo unreachable: fetch failed')`);
    const placeholder = await getConnectorView(db, countryId);
    expect(placeholder).toMatchObject({ status: "not_configured", tokenSet: false, failureCount: 0, lastError: null });
    expect(placeholder.statusMessage).toMatch(/not configured/i);
    await expect(updateConnector(db, ctxOf(admin), { token: "not-configured" })).rejects.toMatchObject({ code: "validation_failed" });
    expect(await dueCatchUps(db)).not.toContain(countryId);
    expect(await runCatchUp({ db, alert: collector.sink }, { countryId, mode: "incremental" })).toMatchObject({ skipped: "not_configured" });
    expect(await recordFailure(db, collector.sink, { countryId, error: "KoBo unreachable" })).toBe(0);

    // A real token that was never verified is "untested": testable from the console, still ignored by the scheduler.
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
    expect(await getConnectorView(db, countryId)).toMatchObject({ status: "untested", authStatus: "unconfigured", configured: true, tokenSet: true, failureCount: 0, lastError: null });
    expect(await dueCatchUps(db)).not.toContain(countryId);
    expect(await runCatchUp({ db, alert: collector.sink }, { countryId, mode: "incremental" })).toMatchObject({ skipped: "not_configured" });
    expect(kobo.requests.length).toBe(calls);
    expect(await journal()).toBe(before);
    expect(collector.alerts).toHaveLength(0);

    expect(await testConnection(db, countryId)).toMatchObject({ ok: true });
    expect(await getConnectorView(db, countryId)).toMatchObject({ status: "ok" });
    expect(await dueCatchUps(db)).toContain(countryId);
  });

  it("backs off, folds identical failures into one journal row and alerts once", async () => {
    expect([0, 1, 2, 3, 7, 12].map(backoffMinutes)).toEqual([0, 1, 2, 4, 60, 60]);
    await db.execute(sql`UPDATE kobo_connectors SET consecutive_failures = 0, alerted_at = NULL, last_error = NULL, last_catchup_at = NULL WHERE country_id = ${countryId}`);
    await db.execute(sql`DELETE FROM ingestion_logs WHERE country_id = ${countryId} AND source IN ('catchup', 'connector')`);
    collector.alerts.length = 0;
    kobo.failWith = 503;
    for (let i = 0; i < 6; i++) await expect(runCatchUp({ db, alert: collector.sink }, { countryId, mode: "incremental" })).rejects.toMatchObject({ code: "server_error" });
    kobo.failWith = null;

    const rows = await db.execute<{ result: string; details: { repeatCount?: number } }>(sql`SELECT result, details FROM ingestion_logs
      WHERE country_id = ${countryId} AND source IN ('catchup', 'connector') ORDER BY id`);
    expect(rows.rows.filter((r) => r.result === "failure")).toHaveLength(1);
    expect(rows.rows.find((r) => r.result === "failure")!.details.repeatCount).toBe(6);
    expect(rows.rows.filter((r) => r.result === "alert")).toHaveLength(1);
    expect(collector.alerts.filter((a) => a.formId === null)).toHaveLength(1);

    const now = new Date();
    expect(await dueCatchUps(db, now)).not.toContain(countryId);
    expect(await dueCatchUps(db, new Date(now.getTime() + 61 * 60_000))).toContain(countryId);
    await recordSuccess(db, { countryId });
  });

  it("purges repeated failures idempotently and keeps the count", async () => {
    await db.execute(sql`DELETE FROM ingestion_logs WHERE country_id = ${countryId}`);
    await db.execute(sql`INSERT INTO ingestion_logs (country_id, source, result, error, error_code)
      SELECT ${countryId}, 'catchup', 'failure', 'KoBo unreachable: fetch failed', 'network' FROM generate_series(1, 40)`);
    await db.execute(sql`INSERT INTO ingestion_logs (country_id, source, result, error, error_code) VALUES (${countryId}, 'catchup', 'failure', 'Other error', 'x'), (${countryId}, 'catchup', 'success', NULL, NULL)`);
    await db.execute(sql`UPDATE kobo_connectors SET consecutive_failures = 5549, last_error = 'boom' WHERE country_id = ${countryId}`);
    const script = readFileSync(new URL("../sql/purge-repeated-failures.sql", import.meta.url), "utf8");
    await db.execute(sql.raw(script));
    await db.execute(sql.raw(script));
    const rows = await db.execute<{ error: string | null; details: { repeatCount?: number } | null }>(sql`SELECT error, details FROM ingestion_logs WHERE country_id = ${countryId} ORDER BY id`);
    expect(rows.rows).toHaveLength(3);
    expect(rows.rows.find((r) => r.error?.startsWith("KoBo"))!.details!.repeatCount).toBe(40);
    const c = await db.execute<{ consecutive_failures: number }>(sql`SELECT consecutive_failures FROM kobo_connectors WHERE country_id = ${countryId}`);
    expect(c.rows[0]!.consecutive_failures).toBe(0);
  });
});

// ---- Day-one integration with a real KoBo account ------------------------------------------------------------------

const formRow = async (id: string): Promise<FormRow> => (await db.select().from(forms).where(eq(forms.id, id)))[0]!;

describeDb("a 403 or 404 on one form stays on that form", () => {
  it("catches up the other forms, keeps the connector authorised and backs off only the refused form", async () => {
    // A country of its own, so that only these three forms are mapped.
    const other = await ensureCountry(db, "ZZ");
    const otherProject = (await makeProject(db, other)).id;
    for (const uid of ["aFine", "aRefused", "aGone"]) addAsset(kobo, uid);
    kobo.submissions.get("aFine")!.push(submission("aFine"), submission("aFine"));
    kobo.submissions.get("aRefused")!.push(submission("aRefused"));
    await discoverForms(db, kobo.client(), other);
    await db.update(forms).set({ projectId: otherProject }).where(and(eq(forms.countryId, other), inArray(forms.assetUid, ["aFine", "aRefused", "aGone"])));
    kobo.failAsset.set("aRefused", 403);
    kobo.failAsset.set("aGone", 404);
    collector.alerts.length = 0;

    const run = await runCatchUp(deps, { countryId: other, mode: "incremental", requestedBy: admin.id });
    const of = (uid: string) => run.forms.find((f) => f.assetUid === uid)!;
    expect(of("aFine")).toMatchObject({ inserted: 2, failed: 0 });
    expect(of("aFine").error).toBeUndefined();
    expect(of("aRefused").error).toMatch(/403/);
    expect(of("aGone").error).toMatch(/404/);
    const connector = await db.execute<{ auth_status: string; consecutive_failures: number }>(sql`SELECT auth_status, consecutive_failures FROM kobo_connectors WHERE country_id = ${other}`);
    expect(connector.rows[0]).toMatchObject({ auth_status: "ok", consecutive_failures: 0 });

    const [refused] = await db.select().from(forms).where(and(eq(forms.countryId, other), eq(forms.assetUid, "aRefused")));
    expect(refused).toMatchObject({ consecutiveFailures: 1 });
    expect(refused!.lastError).toMatch(/403/);
    expect(refused!.catchUpFailedAt).not.toBeNull();
    const now = new Date();
    expect(inFormBackoff(refused!, now)).toBe(true);
    expect(inFormBackoff(refused!, new Date(now.getTime() + 2 * 60_000))).toBe(false);
    const journal = await db.execute<{ error_code: string }>(sql`SELECT error_code FROM ingestion_logs WHERE form_id = ${refused!.id} AND result = 'failure'`);
    expect(journal.rows.length).toBeGreaterThan(0);

    // Once KoBo serves the form again, a run clears its error and its backoff.
    kobo.failAsset.delete("aRefused");
    kobo.failAsset.delete("aGone");
    await runCatchUp(deps, { countryId: other, formId: refused!.id, mode: "incremental", requestedBy: admin.id });
    const after = await formRow(refused!.id);
    expect(after).toMatchObject({ consecutiveFailures: 0, lastError: null, catchUpFailedAt: null });
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${refused!.id}`)).toBe(1);
  });
});

describeDb("large histories are loaded over several runs (resumable catch-up)", () => {
  it("saves the cursor after every page and resumes an interrupted full pass where it stopped", async () => {
    const form = await newForm("aBig");
    const all = Array.from({ length: 7 }, () => submission("aBig"));
    kobo.submissions.get("aBig")!.push(...all);

    // No time budget left: one page (2 submissions on the simulated server) is stored, then the run stops.
    const first = await runCatchUp(deps, { countryId, formId: form.id, mode: "full", requestedBy: admin.id, timeBudgetMs: 0 });
    expect(first.forms[0]).toMatchObject({ pass: "full", pages: 1, inserted: 2, complete: false });
    let f = await formRow(form.id);
    expect(f.catchUpBackfillCursor).not.toBeNull();
    expect(new Date(f.catchUpCursor!).toISOString().slice(0, 19)).toBe(all[1]!._submission_time);
    // The pending pass makes the connector due again without waiting for the interval.
    expect(await dueCatchUps(db)).toContain(countryId);

    // The next run resumes from the saved cursor instead of starting over.
    const second = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id, timeBudgetMs: 0 });
    expect(second.forms[0]).toMatchObject({ pass: "resume", pages: 1, complete: false });
    expect(second.forms[0]!.inserted).toBeGreaterThan(0);
    expect(second.forms[0]!.duplicates).toBeLessThanOrEqual(1);

    const last = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id });
    expect(last.forms[0]).toMatchObject({ pass: "resume", complete: true, failed: 0 });
    f = await formRow(form.id);
    expect(f.catchUpBackfillCursor).toBeNull();
    expect(new Date(f.catchUpCursor!).toISOString().slice(0, 19)).toBe(all[6]!._submission_time);
    for (const s of all) expect(await subs(s._uuid)).toBe(1);

    // Afterwards the runs are incremental again, with the overlap, and known submissions cost no insert.
    const again = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id });
    expect(again.forms[0]).toMatchObject({ pass: "incremental", inserted: 0, duplicates: 7 });
  });

  it("does not move the cursor past a page that could not be stored", async () => {
    const form = await newForm("aStuck");
    const all = Array.from({ length: 4 }, () => submission("aStuck"));
    kobo.submissions.get("aStuck")!.push(...all);
    // After the schema sync (first transaction) the database refuses every transaction: nothing is stored, and the
    // cursor must stay where it was.
    let transactions = 0;
    const failing = (t: Db) => (...args: unknown[]) =>
      ++transactions === 1 ? (t.transaction as (...a: unknown[]) => unknown).apply(t, args) : Promise.reject(new Error("db down"));
    const broken: IngestDeps = { ...deps, db: new Proxy(db, { get: (t, k, r) => (k === "transaction" ? failing(t) : Reflect.get(t, k, r)) }) as Db };
    const r = await runCatchUp(broken, { countryId, formId: form.id, mode: "full", requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ failed: 4, inserted: 0 });
    const f = await formRow(form.id);
    expect(f.catchUpCursor).toBeNull();
    expect(f.catchUpBackfillCursor).not.toBeNull();
    const ok = await runCatchUp(deps, { countryId, formId: form.id, mode: "incremental", requestedBy: admin.id });
    expect(ok.forms[0]).toMatchObject({ pass: "resume", inserted: 4, complete: true });
    expect((await formRow(form.id)).catchUpBackfillCursor).toBeNull();
  });
});

describeDb("KoBo edits supersede the earlier revision", () => {
  const live = (formId: string) => db.execute<{ id: string }>(sql`SELECT id FROM submissions WHERE form_id = ${formId} AND superseded_by IS NULL`);

  it("keeps one live revision, keeps the old one for audit, carries the batch and counts once in analytics", async () => {
    const form = await newForm("aEdit");
    const original = submission("aEdit", { personnes: 3 });
    const first = await ingestSubmission(deps, job(original), { form });
    const lot = await db.execute<{ id: string }>(sql`INSERT INTO datasets (country_id, project_id, code, name) VALUES (${countryId}, ${projectId}, ${`LOT-${randomUUID().slice(0, 8)}`}, 'Edit lot') RETURNING id`);
    const lotId = lot.rows[0]!.id;
    await db.execute(sql`INSERT INTO dataset_submissions (dataset_id, submission_id) VALUES (${lotId}, ${first.submissionId!})`);

    // KoBo edit: new _uuid, same _id and _submission_time, rootUuid / deprecatedID point to the original.
    const edited = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${original._uuid}`, personnes: 5 };
    const second = await ingestSubmission(deps, job(edited), { form });
    expect(second).toMatchObject({ status: "inserted", superseded: [first.submissionId], supersededBy: null });

    expect((await live(form.id)).rows.map((r) => r.id)).toEqual([second.submissionId]);
    const old = await db.execute<{ superseded_by: string; payload: { personnes: number }; lifecycle_changed_at: Date | null }>(
      sql`SELECT superseded_by, payload, lifecycle_changed_at FROM submissions WHERE id = ${first.submissionId!}`);
    expect(old.rows[0]).toMatchObject({ superseded_by: second.submissionId, payload: { personnes: 3 } });
    expect(old.rows[0]!.lifecycle_changed_at).not.toBeNull();

    const lots = await db.execute<{ submission_id: string }>(sql`SELECT submission_id FROM dataset_submissions WHERE dataset_id = ${lotId} ORDER BY added_at`);
    expect(lots.rows.map((r) => r.submission_id).sort()).toEqual([first.submissionId, second.submissionId].sort());

    const obs = await db.execute<{ id: string; personnes: string; dataset_id: string }>(sql`SELECT o.id, o.data->>'personnes' AS personnes, o.dataset_id FROM analytics_observations o
      JOIN submissions s ON s.id = o.id WHERE s.form_id = ${form.id}`);
    expect(obs.rows).toEqual([{ id: second.submissionId, personnes: "5", dataset_id: lotId }]);
    const journal = await db.execute<{ details: { revision?: { superseded: string[] } } }>(sql`SELECT details FROM ingestion_logs WHERE kobo_uuid = ${edited._uuid} AND result = 'success'`);
    expect(journal.rows[0]!.details.revision!.superseded).toEqual([first.submissionId]);

    // Delivering the original again is a duplicate and changes nothing.
    expect((await ingestSubmission(deps, job(original), { form })).status).toBe("duplicate");
    expect((await live(form.id)).rows).toHaveLength(1);
  });

  it("recognises the latest revision whatever the order of arrival", async () => {
    const form = await newForm("aEditLate");
    const original = submission("aEditLate");
    const edit1 = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${original._uuid}` };
    const edit2 = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${edit1._uuid}` };
    const newest = await ingestSubmission(deps, job(edit2), { form });
    const lateOriginal = await ingestSubmission(deps, job(original, "catchup"), { form });
    const lateEdit = await ingestSubmission(deps, job(edit1), { form });
    expect(lateOriginal.supersededBy).toBe(newest.submissionId);
    expect(lateEdit.supersededBy).toBe(newest.submissionId);
    expect((await live(form.id)).rows.map((r) => r.id)).toEqual([newest.submissionId]);
    // Every revision is kept for the audit trail.
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${form.id}`)).toBe(3);
  });

  it("agrees on one live revision when two revisions arrive at the same time", async () => {
    const form = await newForm("aEditRace");
    const original = submission("aEditRace");
    const edited = { ...original, _uuid: randomUUID(), "meta/rootUuid": `uuid:${original._uuid}`, "meta/deprecatedID": `uuid:${original._uuid}` };
    await Promise.all([ingestSubmission(deps, job(original), { form }), ingestSubmission(deps, job(edited), { form })]);
    const rows = await live(form.id);
    expect(rows.rows).toHaveLength(1);
    expect(await subs(edited._uuid)).toBe(1);
    const winner = await db.execute<{ kobo_uuid: string }>(sql`SELECT kobo_uuid::text AS kobo_uuid FROM submissions WHERE id = ${rows.rows[0]!.id}`);
    expect(winner.rows[0]!.kobo_uuid).toBe(edited._uuid);
  });
});

describeDb("periodic reconciliation: deletions, validation status, old edits", () => {
  it("soft-deletes what KoBo no longer lists, stores the validation status, fetches an edit and restores a reappearing record", async () => {
    const form = await newForm("aRecon");
    const [a, b, c] = [submission("aRecon"), submission("aRecon"), submission("aRecon")];
    const list = kobo.submissions.get("aRecon")!;
    list.push(a, b, c);
    await runCatchUp(deps, { countryId, formId: form.id, mode: "full", requestedBy: admin.id });
    const ids = Object.fromEntries((await db.execute<{ id: string; kobo_uuid: string }>(sql`SELECT id, kobo_uuid::text AS kobo_uuid FROM submissions WHERE form_id = ${form.id}`)).rows.map((r) => [r.kobo_uuid, r.id]));

    // In KoBo: b is deleted, a is approved, c is edited (new _uuid, same _id and _submission_time).
    list.splice(list.indexOf(b), 1);
    a._validation_status = { uid: "validation_status_approved", label: "Approved", timestamp: 1772352000, by_whom: "supervisor" };
    const cEdited = { ...c, _uuid: randomUUID(), "meta/rootUuid": `uuid:${c._uuid}`, "meta/deprecatedID": `uuid:${c._uuid}`, personnes: 9 };
    list.splice(list.indexOf(c), 1, cEdited);
    const before = kobo.requests.length;

    const r = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ listed: 2, deleted: 1, restored: 0, validationUpdated: 1, missing: 1, inserted: 1, superseded: 1, failed: 0 });
    // The listing asks KoBo for four fields only.
    const listing = kobo.requests.slice(before).find((q) => q.path.includes("fields="))!;
    expect(decodeURIComponent(listing.path)).toContain('["_id","_uuid","_submission_time","_validation_status"]');

    const rows = await db.execute<{ id: string; kobo_deleted_at: Date | null; validation_status: string | null; superseded_by: string | null }>(
      sql`SELECT id, kobo_deleted_at, validation_status, superseded_by FROM submissions WHERE form_id = ${form.id}`);
    const byId = new Map<string, (typeof rows.rows)[number]>(rows.rows.map((x) => [x.id, x]));
    expect(byId.get(ids[b._uuid as string]!)!.kobo_deleted_at).not.toBeNull();
    expect(byId.get(ids[a._uuid as string]!)!.validation_status).toBe("validation_status_approved");
    expect(byId.get(ids[c._uuid as string]!)!.superseded_by).not.toBeNull();
    expect(await subs(cEdited._uuid)).toBe(1);
    // Analytics see a and the edited c; the deleted b and the old c stay in the table for audit.
    const obs = await db.execute<{ personnes: string }>(sql`SELECT o.data->>'personnes' AS personnes FROM analytics_observations o JOIN submissions s ON s.id = o.id WHERE s.form_id = ${form.id} ORDER BY 1`);
    expect(obs.rows.map((x) => x.personnes)).toEqual(["3", "9"]);
    expect(rows.rows).toHaveLength(4);
    // The incremental analytics refresh sees the day of the deleted record.
    const dirty = await db.execute<{ day: string }>(sql`SELECT day::text AS day FROM analytics_dirty_days(${projectId}::uuid, now() - interval '1 minute')`);
    expect(dirty.rows.map((x) => x.day)).toContain("2026-03-01");

    const f = await formRow(form.id);
    expect(f.lastReconciledAt).not.toBeNull();
    expect(isReconcileDue(f, 1440, new Date())).toBe(false);
    expect(isReconcileDue(f, 1440, new Date(Date.now() + 1441 * 60_000))).toBe(true);

    // A record listed again is restored.
    list.push(b);
    const again = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(again.forms[0]).toMatchObject({ deleted: 0, restored: 1, missing: 0 });
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${form.id} AND kobo_deleted_at IS NOT NULL`)).toBe(0);
  });

  it("does not flag a mass deletion coming from a partial listing, and alerts instead", async () => {
    const form = await newForm("aPartial");
    for (let i = 0; i < 22; i++) await ingestSubmission(deps, job(submission("aPartial")), { form });
    await db.execute(sql`UPDATE forms SET catch_up_cursor = now() WHERE id = ${form.id}`);
    // KoBo lists nothing for this form (e.g. a token that only sees part of the submissions).
    const r = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ listed: 0, deleted: 0 });
    expect(r.forms[0]!.error).toMatch(/22 of 22/);
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${form.id} AND kobo_deleted_at IS NOT NULL`)).toBe(0);
    const log = await db.execute<{ error_code: string }>(sql`SELECT error_code FROM ingestion_logs WHERE form_id = ${form.id} AND result = 'failure' ORDER BY id DESC LIMIT 1`);
    expect(log.rows[0]!.error_code).toBe("reconcile_mass_deletion");
  });

  it("skips a form whose first full pass is not complete", async () => {
    const form = await newForm("aNotYet");
    const r = await runReconcile(deps, { countryId, formId: form.id, requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ skipped: "not_caught_up" });
  });
});

describeDb("personal data never reaches the database (R-NF-15)", () => {
  const SECRETS = ["Rakotonirina", "Razafindrabe", "Soafaraniaina", "+261340000001", "+261330000002", "Andrianaivo"];
  const leaks = async () => {
    let n = 0;
    for (const secret of SECRETS) {
      n += await count(sql`SELECT count(*) AS n FROM submissions WHERE payload::text LIKE ${`%${secret}%`}`);
      n += await count(sql`SELECT count(*) AS n FROM ingestion_logs WHERE details::text LIKE ${`%${secret}%`} OR error LIKE ${`%${secret}%`}`);
    }
    return n;
  };

  it("drops excluded questions, also inside groups and repeat items, by webhook and by catch-up", async () => {
    const form = await newForm("aPii");
    await db.update(forms).set({ normalisation: { excludeFields: ["nom", "contact/telephone", "menage/prenom"], subject: { kind: "household", countField: "count(menage)" } } }).where(eq(forms.id, form.id));
    const f = await formRow(form.id);
    const byWebhook = submission("aPii", {
      nom: "Rakotonirina", "identite/nom": "Razafindrabe", "contact/telephone": "+261340000001", "contact/ville": "Toliara",
      menage: [{ "menage/prenom": "Soafaraniaina", "menage/age": 7 }, { "menage/prenom": "Andrianaivo", "menage/age": 40 }],
    });
    await ingestSubmission(deps, job(byWebhook), { form: f });
    kobo.submissions.get("aPii")!.push(submission("aPii", { nom: "Rakotonirina", "contact/telephone": "+261330000002" }));
    await runCatchUp(deps, { countryId, formId: f.id, mode: "full", requestedBy: admin.id });

    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${f.id}`)).toBe(2);
    expect(await leaks()).toBe(0);
    const stored = await db.execute<{ payload: Record<string, unknown>; subject_count: number }>(sql`SELECT payload, subject_count FROM submissions WHERE kobo_uuid = ${byWebhook._uuid as string}`);
    expect(stored.rows[0]!.payload).toMatchObject({ "contact/ville": "Toliara", menage: [{ "menage/age": 7 }, { "menage/age": 40 }] });
    expect(stored.rows[0]!.payload).not.toHaveProperty("nom");
    // The repeat is read through count(): two household members.
    expect(stored.rows[0]!.subject_count).toBe(2);
  });

  it("removes questions excluded later from stored payloads when the form is reprocessed", async () => {
    const form = await newForm("aPiiLater");
    const p = submission("aPiiLater", { nom: "Rakotonirina" });
    await ingestSubmission(deps, job(p), { form });
    expect(await leaks()).toBeGreaterThan(0);
    await db.update(forms).set({ normalisation: { excludeFields: ["nom"] } }).where(eq(forms.id, form.id));
    expect(await reprocessForm(db, { countryId, formId: form.id })).toMatchObject({ processed: 1, errors: 0, purged: 1 });
    expect(await leaks()).toBe(0);
    // One-way (ADR-0027): taking the question off the list and reprocessing cannot bring back what was never stored.
    await db.update(forms).set({ normalisation: { excludeFields: [] } }).where(eq(forms.id, form.id));
    expect(await reprocessForm(db, { countryId, formId: form.id })).toMatchObject({ processed: 1, errors: 0 });
    expect(await leaks()).toBe(0);
  });
});

describeDb("unknown site codes go to the quarantine (R-GEO-3)", () => {
  it("holds a submission whose only place is an unknown site code, and resolves the code once mapped", async () => {
    const form = await newForm("aSiteCode");
    await db.update(forms).set({ normalisation: { place: { siteField: "site_code" } } }).where(eq(forms.id, form.id));
    const f = await formRow(form.id);
    invalidateGeoIndex(countryId);
    const mk = () => submission("aSiteCode", { "lieu/region": undefined, "lieu/district": undefined, "lieu/commune": undefined, site_code: "PF-999" });
    expect((await ingestSubmission(deps, job(mk()), { form: f })).location).toBe("quarantined");
    const q = await db.execute<{ id: string; reason: string; label: string }>(sql`SELECT id, reason, label FROM location_quarantine WHERE country_id = ${countryId} AND location_key = 'site:pf 999'`);
    expect(q.rows[0]).toMatchObject({ reason: "unknown_site", label: "site PF-999" });
    const res = await resolveQuarantine(db, ctxOf(admin), q.rows[0]!.id, { unitId: ref.tana!, createAlias: true }, () => true);
    expect(res.reintegrated).toBe(1);
    invalidateGeoIndex(countryId);
    expect((await ingestSubmission(deps, job(mk()), { form: f })).location).toBe("resolved");
  });
});
