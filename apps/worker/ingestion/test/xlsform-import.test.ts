import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { forms, type Db, type SessionUser } from "@mdp/db";
import { getForm } from "../src/admin";
import { runCatchUp } from "../src/catchup";
import { deriveSchema } from "../src/derive";
import { attachOfflineForms, discoverForms, importXlsform, insertVersion, loadSchemaIndex, offlineAssetUid, syncFormSchema, xlsformVersionId } from "../src/forms";
import { importSites, listSites } from "../src/geo-admin";
import { invalidateGeoIndex } from "../src/geo-resolve";
import { ingestSubmission, type IngestDeps } from "../src/ingest";
import { KoboError, type KoboContent } from "../src/kobo";
import { syntheticFmrSubmissions, syntheticFmsSubmissions } from "../src/synthetic";
import { parseXlsform } from "../src/xlsform";
import { alertCollector, closeDb, ctxOf, describeDb, ensureCountry, makeAdmin, makeProject, openDb, startMockKobo, type MockKobo } from "./helpers";
import { fmrFile, fmsFile } from "./xlsform-fixtures";

/**
 * Configuring the platform from the XLSForm files before the KoBo account exists, then attaching the forms to the
 * real assets when the connector arrives (ADR-0023). The simulated KoBo server plays the IOM account.
 */

let db: Db;
let countryId: string;
let admin: SessionUser;
let kobo: MockKobo;
let projectId: string;
let deps: IngestDeps;
const collector = alertCollector();

const count = async (q: ReturnType<typeof sql>) => Number((await db.execute<{ n: string }>(q)).rows[0]?.n);
const job = (payload: Record<string, unknown>) => ({ countryId, payload, receivedAt: new Date().toISOString(), source: "webhook" as const });

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return;
  db = openDb();
  countryId = await ensureCountry(db, "XL");
  admin = await makeAdmin(db, countryId);
  projectId = (await makeProject(db, countryId)).id;
  kobo = await startMockKobo();
  deps = { db, alert: collector.sink, kobo: async () => kobo.client() };
});
afterAll(async () => {
  await kobo?.close();
  if (db) await closeDb(db);
});

describeDb("XLSForm import before the KoBo account exists (ADR-0023)", () => {
  it("creates an offline form with its version, the proposed configuration applied, and audits it", async () => {
    const r = await importXlsform(db, ctxOf(admin), { file: fmrFile(), fileName: "FMR_for_Pandemic_Fund_-_Madagascar.xlsx" });
    expect(r.form).toMatchObject({ created: true, offline: true, assetUid: offlineAssetUid("4211d471-acb1-45ec-909b-7affdd939480") });
    expect(r.form.name).toBe("FMR_for_Pandemic_Fund_-_Madagascar");
    expect(r.version).toMatchObject({ number: 1, created: true });
    expect(r.version.fieldCount).toBeGreaterThanOrEqual(40);
    expect(r.preset).toMatchObject({ key: "dtm-fmr", applied: true });
    expect(r.choiceListIssues.map((c) => c.listName).sort()).toEqual(["commune", "district", "fokontany", "region"]);
    const view = (await getForm(db, countryId, r.form.id))!;
    expect(view).toMatchObject({ source: "xlsform", offline: true, koboStatus: "offline", xlsformIdString: "4211d471-acb1-45ec-909b-7affdd939480", attachedAt: null });
    expect(view.normalisation.subject.kind).toBe("group");
    expect(view.normalisation.excludeFields).toContain("nom_enumerateur");
    expect(view.versions[0]).toMatchObject({ status: "active", koboVersionId: r.version.koboVersionId });
    const schema = await loadSchemaIndex(db, view.currentVersionId);
    expect(schema.choiceLabels("metadata/m0641_fmr_fmp_code", "quai_orange")[0]).toBe("Quai Orange - Majunga");
    const audit = await db.execute<{ action: string }>(sql`SELECT action FROM audit_events WHERE entity_id = ${r.form.id} ORDER BY id`);
    expect(audit.rows.map((a) => a.action)).toEqual(["form.import_xlsform"]);
  });

  it("re-importing the same file adds nothing; a changed file adds a version and leaves the configuration alone", async () => {
    const again = await importXlsform(db, ctxOf(admin), { file: fmrFile() });
    expect(again.form.created).toBe(false);
    expect(again.version).toMatchObject({ number: 1, created: false });
    expect(again.preset?.applied).toBe(false);
    // Simulate a corrected questionnaire: same id_string, one more question.
    const parsed = await parseXlsform(fmrFile());
    await db.update(forms).set({ normalisation: { ...(await getForm(db, countryId, again.form.id))!.normalisation, duplicateKey: ["custom"] } }).where(eq(forms.id, again.form.id));
    const content: KoboContent = { ...parsed.content, survey: [...(parsed.content.survey ?? []), { type: "text", name: "remarque_ajoutee", label: ["Remarque", null] }] };
    // Same path as the import: a changed content hash gives a new version id.
    const v = await db.transaction((tx) => insertVersion(tx, { id: again.form.id }, { koboVersionId: xlsformVersionId({ version: "0.2", content }), content, deployedAt: null, makeActive: true }));
    expect(v.created).toBe(true);
    const view = (await getForm(db, countryId, again.form.id))!;
    expect(view.versions.map((x) => x.status)).toEqual(["active", "archived"]);
    expect((view.versions[0]!.changes as { added: string[] }).added).toEqual(["remarque_ajoutee"]);
    expect(view.normalisation.duplicateKey).toEqual(["custom"]);
  });

  it("ingests synthetic FMR records against the offline form: sites resolved through aliases, counts, exclusion, rounded coordinates", async () => {
    const sitesResult = await importSites(db, ctxOf(admin), { preset: "dtm-fmp-madagascar" });
    expect(sitesResult).toMatchObject({ created: 8, updated: 0, preset: "dtm-fmp-madagascar" });
    expect(sitesResult.aliasesAdded).toBeGreaterThanOrEqual(20);
    const sites = await listSites(db, countryId, { limit: 50, offset: 0 });
    const portBe = sites.items.find((s) => s.code === "mjn_port_be")!;
    expect(portBe.aliases).toEqual(expect.arrayContaining(["port_intl", "port_be"]));
    // Idempotent: a second import updates the same sites.
    expect(await importSites(db, ctxOf(admin), { preset: "dtm-fmp-madagascar" })).toMatchObject({ created: 0, updated: 8, aliasesAdded: 0 });
    invalidateGeoIndex(countryId);

    const [form] = await db.select().from(forms).where(eq(forms.xlsformIdString, "4211d471-acb1-45ec-909b-7affdd939480"));
    await db.update(forms).set({ projectId }).where(eq(forms.id, form!.id));
    const f = (await db.select().from(forms).where(eq(forms.id, form!.id)))[0]!;
    const schema = deriveSchema((await parseXlsform(fmrFile())).content);
    const rows = syntheticFmrSubmissions(schema, { assetUid: f.assetUid, version: "xlsform-local", count: 12, seed: 3 });
    for (const row of rows) {
      const res = await ingestSubmission(deps, job(row), { form: f, koboClient: null });
      expect(res.status).toBe("inserted");
    }
    const stored = await db.execute<{
      payload: Record<string, unknown>; subject_count: number; subject: Record<string, unknown>; site_id: string | null; location_status: string; event_date: string;
      quality_flags: string[]; normalisation_status: string;
    }>(sql`SELECT payload, subject_count, subject, site_id, location_status, event_date::text, quality_flags, normalisation_status
           FROM submissions WHERE form_id = ${f.id} ORDER BY submitted_at`);
    expect(stored.rows).toHaveLength(12);
    for (const s of stored.rows) {
      expect(s.normalisation_status).toBe("ok");
      // Site code -> label -> alias of the registered site; the region label is unknown to the (empty) reference, so the
      // place itself stays quarantined until the geographic reference is loaded, but the site is attached.
      expect(s.site_id).not.toBeNull();
      expect(s.payload).not.toHaveProperty("metadata/nom_enumerateur");
      expect(String(s.payload["metadata/m1650_loc_gps_coords"])).toMatch(/^-?\d+\.\d{1,3} -?\d+\.\d{1,3} /);
      expect(s.event_date).toBe(s.payload["metadata/m1855_meta_assessment_date"]);
      const p = s.payload;
      const n = (k: string) => Number(p[`demographics/${k}`] ?? 0);
      const total = n("m2589_fmr_num_men_enter") + n("m2590_fmr_num_women_enter") + n("m2591_fmr_num_boys_enter") + n("m2592_fmr_num_girls_enter")
        + n("m2589_fmr_num_men_leave") + n("m2590_fmr_num_women_leave") + n("m2591_fmr_num_boys_leave") + n("m2592_fmr_num_girls_leave");
      expect(s.subject_count).toBe(total);
      expect(s.subject.direction).toBe(p["demographics/type_mouvement"]);
      const b = s.subject._breakdowns as Record<string, Record<string, number>>;
      expect(b.sex!.male! + b.sex!.female!).toBe(total);
      // A category whose questions were all skipped (the leave counters of an entry) is simply absent.
      expect((b.direction!.in ?? 0) + (b.direction!.out ?? 0)).toBe(total);
    }
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${f.id} AND payload ? 'metadata/nom_enumerateur'`)).toBe(0);
    // No live revision was flagged as a normalisation error and the site assignment is consistent across records of one site.
    const bySite = await db.execute<{ site_id: string; codes: string[] }>(sql`SELECT site_id, array_agg(DISTINCT payload->>'metadata/m0641_fmr_fmp_code') AS codes
      FROM submissions WHERE form_id = ${f.id} GROUP BY site_id`);
    for (const g of bySite.rows) expect(g.codes).toHaveLength(1);
  });

  it("keeps the offline form out of the catch-up and refuses a schema sync while no asset matches", async () => {
    const [form] = await db.select().from(forms).where(eq(forms.xlsformIdString, "4211d471-acb1-45ec-909b-7affdd939480"));
    const r = await runCatchUp(deps, { countryId, formId: form!.id, mode: "incremental", requestedBy: admin.id });
    expect(r.forms[0]).toMatchObject({ skipped: "offline", fetched: 0 });
    await expect(syncFormSchema(db, kobo.client(), form!)).rejects.toMatchObject({ code: "not_found" } satisfies Partial<KoboError>);
    expect((await getForm(db, countryId, form!.id))!.offline).toBe(true);
  });

  it("attaches the offline form to the KoBo asset bearing its id_string when the account arrives, keeping everything", async () => {
    const parsed = await parseXlsform(fmrFile());
    const content: KoboContent = { ...parsed.content, settings: { ...(parsed.content.settings as Record<string, unknown>) } };
    kobo.assets.set("aFmrReal", { uid: "aFmrReal", name: "FMR Pandemic Fund", deployedVersion: "vFmr1", content, versions: { vFmr1: content } });
    kobo.submissions.set("aFmrReal", []);
    // An unrelated asset is discovered as usual (its detail is read once to compare the id_string).
    kobo.assets.set("aOther", { uid: "aOther", name: "Other", deployedVersion: "v1", content: { survey: [{ type: "text", name: "x" }], settings: { id_string: "other" } }, versions: {} });
    kobo.submissions.set("aOther", []);
    const before = (await db.select().from(forms).where(eq(forms.xlsformIdString, "4211d471-acb1-45ec-909b-7affdd939480")))[0]!;
    // An indicator and the monitoring point pages of the project name the form by its (offline) key.
    await db.execute(sql`INSERT INTO indicators (country_id, project_id, code, name, form_key, kind, definition, rebuild_pending)
      VALUES (${countryId}, ${projectId}, 'observed_attach', '{"fr":"Voyageurs"}'::jsonb, ${before.assetUid}, 'count', '{"kind":"count"}'::jsonb, false)`);
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{analytics}',
      ${JSON.stringify({ sitePages: { entries: "observed_attach", forms: [{ formKey: before.assetUid, name: "FMR" }, { formKey: "aKept", name: "FMS" }] } })}::jsonb) WHERE id = ${projectId}`);
    const r = await discoverForms(db, kobo.client(), countryId);
    expect(r.attached).toEqual([{ formId: before.id, assetUid: "aFmrReal", idString: "4211d471-acb1-45ec-909b-7affdd939480" }]);
    expect(r.created).toBe(1); // aOther only: the FMR asset took the offline form over
    const after = (await getForm(db, countryId, before.id))!;
    expect(after).toMatchObject({ assetUid: "aFmrReal", source: "xlsform", offline: false, projectId, name: "FMR Pandemic Fund" });
    expect(after.attachedAt).not.toBeNull();
    expect(after.normalisation.subject.kind).toBe("group");
    expect(after.submissionCount).toBe(12);
    expect(await count(sql`SELECT count(*) AS n FROM forms WHERE country_id = ${countryId} AND xlsform_id_string = '4211d471-acb1-45ec-909b-7affdd939480'`)).toBe(1);
    expect(kobo.requests.some((q) => q.path.startsWith("/api/v2/assets/aFmrReal"))).toBe(true);
    // They follow the form to its KoBo key; the indicator is queued for a new computation.
    const moved = await db.execute<{ form_key: string; rebuild_pending: boolean; version: number }>(sql`SELECT form_key, rebuild_pending, version FROM indicators WHERE project_id = ${projectId} AND code = 'observed_attach'`);
    expect(moved.rows[0]).toMatchObject({ form_key: "aFmrReal", rebuild_pending: true, version: 2 });
    const pages = await db.execute<{ p: unknown }>(sql`SELECT settings #> '{analytics,sitePages}' AS p FROM projects WHERE id = ${projectId}`);
    expect(pages.rows[0]!.p).toEqual({ entries: "observed_attach", forms: [{ formKey: "aFmrReal", name: "FMR" }, { formKey: "aKept", name: "FMS" }] });
    const audit = await db.execute<{ action: string }>(sql`SELECT action FROM audit_events WHERE entity_id = ${before.id} AND action = 'form.attach'`);
    expect(audit.rows).toHaveLength(1);
    // Nothing waits any more: a second discovery reads no asset detail.
    kobo.requests.length = 0;
    expect((await attachOfflineForms(db, kobo.client(), countryId)).length).toBe(0);
    expect(kobo.requests).toHaveLength(0);
    // The schema sync now records the KoBo version next to the XLSForm versions; its content is the same questionnaire.
    const synced = await syncFormSchema(db, kobo.client(), { id: before.id, assetUid: "aFmrReal" });
    expect(synced).toMatchObject({ koboVersionId: "vFmr1", created: true });
    const view = (await getForm(db, countryId, before.id))!;
    expect(view.versions[0]).toMatchObject({ koboVersionId: "vFmr1", status: "active" });
    expect((view.versions[0]!.changes as { typeChanged: unknown[] }).typeChanged).toEqual([]);
  });

  it("imports the FMS survey too and ingests records with the family repeat", async () => {
    const r = await importXlsform(db, ctxOf(admin), { file: fmsFile(), fileName: "FMS.xlsx" });
    expect(r.preset).toMatchObject({ key: "dtm-fms", applied: true });
    expect(r.choiceListIssues.find((c) => c.listName === "region")).toMatchObject({ reason: "external", source: "fktliste" });
    await db.update(forms).set({ projectId }).where(eq(forms.id, r.form.id));
    const f = (await db.select().from(forms).where(eq(forms.id, r.form.id)))[0]!;
    const schema = deriveSchema((await parseXlsform(fmsFile())).content);
    const rows = syntheticFmsSubmissions(schema, { assetUid: f.assetUid, version: "v1", count: 30, seed: 5 });
    for (const row of rows) expect((await ingestSubmission(deps, job(row), { form: f, koboClient: null })).status).toBe("inserted");
    const stored = await db.execute<{ payload: Record<string, unknown>; subject: Record<string, unknown>; subject_count: number; site_id: string | null }>(
      sql`SELECT payload, subject, subject_count, site_id FROM submissions WHERE form_id = ${f.id}`,
    );
    expect(stored.rows).toHaveLength(30);
    for (const s of stored.rows) {
      expect(s.subject_count).toBe(1);
      expect(s.site_id).not.toBeNull();
      for (const k of ["itineraire/test_vih", "itineraire/date_test_vih", "itineraire/antecedent_sante", "fin/contact_enumerateur", "metadata/nom_enumerateur", "fin/info"]) {
        expect(s.payload).not.toHaveProperty(k);
      }
    }
    const withFamily = stored.rows.filter((s) => Array.isArray(s.payload["socio_demographie/famille_repondant"]));
    expect(withFamily.length).toBeGreaterThan(0);
    for (const s of withFamily) expect(s.subject.familySize).toBe(String((s.payload["socio_demographie/famille_repondant"] as unknown[]).length));
    expect(await count(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${f.id} AND payload::text LIKE '%contact_enumerateur%'`)).toBe(0);
  });
});
