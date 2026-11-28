import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { forms, loadSessionUser, newSessionToken, type Db, type FormRow, type SessionUser } from "@mdp/db";
import type { Role } from "@mdp/shared";
import { listSubmissions } from "../src/admin";
import { discoverForms, syncFormSchema } from "../src/forms";
import { ingestSubmission, type IngestDeps } from "../src/ingest";
// Route handler of the web app, exercised through real Request objects and real sessions.
import { GET as submissionsRoute } from "../../../web/app/api/(ingestion)/ingestion/submissions/route";
import { addAsset, alertCollector, closeDb, describeDb, ensureCountry, makeProject, openDb, seedReference, startMockKobo, submission, type MockKobo } from "./helpers";

/**
 * List of the submissions received for a project (Data screen), through the real ingestion path: reception state,
 * filters, project isolation, usable rows only (ADR-0010) and no answer in the result (R-NF-13, R-NF-15).
 */

let db: Db;
let countryId: string;
let kobo: MockKobo;
let projectId: string;
let otherProjectId: string;
let deps: IngestDeps;
const collector = alertCollector();

const job = (payload: Record<string, unknown>) => ({ countryId, payload, receivedAt: new Date().toISOString(), source: "webhook" as const });

async function newForm(uid: string, project: string, normalisation?: Record<string, unknown>): Promise<FormRow> {
  addAsset(kobo, uid);
  await discoverForms(db, kobo.client(), countryId);
  const [form] = await db.select().from(forms).where(and(eq(forms.assetUid, uid), eq(forms.countryId, countryId)));
  await db.update(forms).set({ projectId: project, ...(normalisation ? { normalisation } : {}) }).where(eq(forms.id, form!.id));
  await syncFormSchema(db, kobo.client(), form!);
  return (await db.select().from(forms).where(eq(forms.id, form!.id)))[0]!;
}

const page = { limit: 50, offset: 0 };

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return;
  db = openDb();
  countryId = await ensureCountry(db, "SL");
  projectId = (await makeProject(db, countryId)).id;
  otherProjectId = (await makeProject(db, countryId)).id;
  await seedReference(db, countryId);
  kobo = await startMockKobo();
  deps = { db, alert: collector.sink, kobo: async () => kobo.client() };
});
afterAll(async () => {
  await kobo?.close();
  if (db) await closeDb(db);
});

describeDb("submissions received for a project (Data screen)", () => {
  it("gives the reception state of each submission, filters them, keeps projects apart and never returns an answer", async () => {
    const form = await newForm("sList", projectId, { duplicateKey: ["personnes", "sexe"], rules: [{ field: "personnes", kind: "range", min: 1, max: 5 }] });
    const broken = await newForm("sListErr", projectId, { time: { timezone: "Not/AZone" } });
    const elsewhere = await newForm("sListOther", otherProjectId);

    const first = submission("sList");
    const ok = await ingestSubmission(deps, job(first), { form });
    const duplicate = await ingestSubmission(deps, job(submission("sList")), { form });
    const unresolved = await ingestSubmission(deps, job(submission("sList", { personnes: 5, "lieu/commune": "Lieu Inconnu Sud" })), { form });
    const outOfRange = await ingestSubmission(deps, job(submission("sList", { personnes: 9 })), { form });
    const failed = await ingestSubmission(deps, job(submission("sListErr")), { form: broken });
    const other = await ingestSubmission(deps, job(submission("sListOther")), { form: elsewhere });

    const all = await listSubmissions(db, countryId, { projectId, ...page });
    expect(all.total).toBe(5);
    const stateOf = Object.fromEntries(all.items.map((i) => [i.id, i.state]));
    expect(stateOf).toEqual({
      [ok.submissionId!]: "received",
      [duplicate.submissionId!]: "duplicate",
      [unresolved.submissionId!]: "unresolved",
      [outOfRange.submissionId!]: "to_check",
      [failed.submissionId!]: "error",
    });
    expect(all.summary).toMatchObject({ total: 5, attention: 4, unresolvedPlaces: 1 });
    expect(all.summary.lastSubmittedAt).not.toBeNull();
    expect(all.forms.map((f) => [f.id, f.count, f.attention, f.unresolvedPlaces]).sort()).toEqual([[form.id, 4, 3, 1], [broken.id, 1, 1, 0]].sort());

    // Reception metadata only: no answer, no enumerator name, no raw payload.
    const text = JSON.stringify(all);
    expect(text).not.toContain("collector1");
    expect(text).not.toContain("payload");
    const byId = new Map(all.items.map((i) => [i.id, i]));
    // The unresolved place label is free text of the enumerator: absent by default, given to who resolves places.
    expect(all.items.every((i) => i.locationLabel === null)).toBe(true);
    expect(text).not.toContain("Lieu Inconnu Sud");
    const forResolver = await listSubmissions(db, countryId, { projectId, ...page }, { placeLabels: true });
    const labelOf = new Map(forResolver.items.map((i) => [i.id, i.locationLabel]));
    expect(labelOf.get(unresolved.submissionId!)).toContain("Lieu Inconnu Sud");
    expect(labelOf.get(ok.submissionId!)).toBeNull();
    expect(byId.get(ok.submissionId!)).toMatchObject({ koboId: String(first._id), formId: form.id, receivedVia: "webhook", observedOn: "2026-03-01" });
    expect(byId.get(outOfRange.submissionId!)!.qualityFlags).toContain("range:personnes");

    // Filters narrow the list, never the summary of the project.
    const dup = await listSubmissions(db, countryId, { projectId, state: "duplicate", ...page });
    expect(dup.items.map((i) => i.id)).toEqual([duplicate.submissionId]);
    expect(dup.summary.total).toBe(5);
    expect((await listSubmissions(db, countryId, { projectId, formId: broken.id, ...page })).items.map((i) => i.id)).toEqual([failed.submissionId]);
    expect((await listSubmissions(db, countryId, { projectId, q: String(first._id), ...page })).items.map((i) => i.id)).toContain(ok.submissionId);
    expect((await listSubmissions(db, countryId, { projectId, q: "100%", ...page })).total).toBe(0);
    expect((await listSubmissions(db, countryId, { projectId, from: "2026-03-01", to: "2026-03-01", ...page })).total).toBe(5);
    const later = await listSubmissions(db, countryId, { projectId, from: "2026-03-02", ...page });
    expect(later.total).toBe(0);
    expect(later.summary.total).toBe(0);
    expect((await listSubmissions(db, countryId, { projectId, limit: 2, offset: 0 })).items).toHaveLength(2);

    // Order: newest first by default, and by KoBo number on request.
    const numbers = async (sort: "received_desc" | "received_asc" | "reference_asc" | "reference_desc") =>
      (await listSubmissions(db, countryId, { projectId, sort, ...page })).items.map((i) => Number(i.koboId));
    const ascending = [...(await numbers("reference_asc"))];
    expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
    expect(await numbers("reference_desc")).toEqual([...ascending].reverse());
    expect(all.items.map((i) => i.id)).toEqual((await listSubmissions(db, countryId, { projectId, sort: "received_desc", ...page })).items.map((i) => i.id));
    expect((await listSubmissions(db, countryId, { projectId, sort: "received_asc", ...page })).items[0]!.id).toBe(ok.submissionId);

    // The other project sees its own submission only.
    expect((await listSubmissions(db, countryId, { projectId: otherProjectId, ...page })).items.map((i) => i.id)).toEqual([other.submissionId]);

    // A submission deleted in KoBo is not usable any more (ADR-0010): it leaves the list and the summary.
    await db.execute(sql`UPDATE submissions SET kobo_deleted_at = now() WHERE id = ${outOfRange.submissionId}`);
    const afterDeletion = await listSubmissions(db, countryId, { projectId, ...page });
    expect(afterDeletion.total).toBe(4);
    expect(afterDeletion.summary).toMatchObject({ total: 4, attention: 3 });
  });
  it("serves the list through the route: session, data:read on the project, place labels for the resolving roles only", async () => {
    const member = async (role: Role, project: string): Promise<{ user: SessionUser; cookie: string }> => {
      const id = randomUUID();
      await db.execute(sql`INSERT INTO users (id, country_id, email, name, auth_provider, status) VALUES (${id}::uuid, ${countryId}::uuid, ${`u-${id.slice(0, 8)}@example.test`}, ${"User " + id.slice(0, 4)}, 'oidc', 'active')`);
      await db.execute(sql`INSERT INTO memberships (user_id, project_id, role) VALUES (${id}::uuid, ${project}::uuid, ${role})`);
      const { token, tokenHash } = newSessionToken();
      await db.execute(sql`INSERT INTO sessions (user_id, token_hash, expires_at, absolute_expires_at) VALUES (${id}::uuid, ${tokenHash}, now() + interval '1 hour', now() + interval '8 hours')`);
      return { user: (await loadSessionUser(db, id))!, cookie: `mdp_session=${token}` };
    };
    const call = async (query: Record<string, string>, cookie?: string) => {
      const res = await submissionsRoute(new Request(`http://localhost:3000/api/ingestion/submissions?${new URLSearchParams(query)}`, { headers: cookie ? { cookie } : {} }), { params: Promise.resolve({}) });
      const text = await res.text();
      return { status: res.status, text, body: JSON.parse(text) as { total?: number; items?: { locationLabel: string | null }[] } };
    };
    const analyst = await member("country_analyst", projectId);
    const manager = await member("project_manager", projectId);
    const outsider = await member("country_analyst", otherProjectId);

    expect((await call({ projectId })).status).toBe(401);

    // A reader of the project gets the list, without any place label: that label is free text of the enumerator.
    const read = await call({ projectId }, analyst.cookie);
    expect(read.status).toBe(200);
    // Four usable submissions: the first test marked one as deleted in KoBo.
    expect(read.body.total).toBe(4);
    expect(read.body.items!.every((i) => i.locationLabel === null)).toBe(true);
    expect(read.text).not.toContain("Lieu Inconnu Sud");

    // The role that maps the forms of the project resolves the places, so it reads the label of an unresolved one.
    const resolve = await call({ projectId }, manager.cookie);
    expect(resolve.status).toBe(200);
    expect(resolve.body.items!.some((i) => i.locationLabel?.includes("Lieu Inconnu Sud"))).toBe(true);

    // A member of another project is answered as for an unknown project, and reads only its own project.
    expect((await call({ projectId }, outsider.cookie)).status).toBe(404);
    expect((await call({ projectId: randomUUID() }, analyst.cookie)).status).toBe(404);
    const own = await call({ projectId: otherProjectId }, outsider.cookie);
    expect(own.status).toBe(200);
    expect(own.body.total).toBe(1);

    // A query the contract refuses is refused before any read.
    const refused = await call({ projectId, limit: "500" }, analyst.cookie);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(refused.body.items).toBeUndefined();
  });
});
