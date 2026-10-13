import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { forms, type Db, type FormRow, type SessionUser } from "@mdp/db";
import { INGESTION_QUEUES } from "@mdp/shared";
import { fieldCatalog, getForm, listRuns, updateForm } from "../src/admin";
import { backoffMinutes, dueCatchUps, runCatchUp } from "../src/catchup";
import { encryptSecret } from "../src/crypto";
import { readFileSync } from "node:fs";
import { getConnectorView, isPlaceholderToken, rotateWebhookSecret, testConnection, updateConnector } from "../src/connector";
import { recordFailure, recordSuccess } from "../src/failures";
import { discoverForms, syncFormSchema } from "../src/forms";
import {
  addUnitAlias, createSite, createUnit, geoCoverage, importBoundaries, importUnits, listBoundarySets, listUnitCodes, reassignSites,
} from "../src/geo-admin";
import { invalidateGeoIndex } from "../src/geo-resolve";
import { ingestSubmission, type IngestDeps } from "../src/ingest";
import { getQuarantine, listQuarantine, resolveQuarantine, resolveQuarantineBulk } from "../src/quarantine";
import { reprocessForm } from "../src/reprocess";
import { handleWebhook } from "../src/webhook";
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
    const again = await handleWebhook(req(p, { authorization: `Bearer ${secret}` }), options);
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ status: "accepted", duplicate: true });
    expect(sent).toHaveLength(1);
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

  it("rate limits per client", async () => {
    const { sender } = fakeSender();
    const options = { db, sender: async () => sender, options: { rateLimitMax: 2, rateLimitWindowSeconds: 60 } };
    const h = { "x-mdp-webhook-secret": secret, "x-forwarded-for": "198.51.100.99" };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await handleWebhook(req(submission("aHook"), h), options)).status);
    expect(statuses).toEqual([202, 202, 429, 429]);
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

    // A real token that was never verified is still not_configured for the scheduler.
    await updateConnector(db, ctxOf(admin), { baseUrl: kobo.url, token: kobo.token });
    expect(await getConnectorView(db, countryId)).toMatchObject({ status: "not_configured", configured: true });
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
