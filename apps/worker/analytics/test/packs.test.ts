import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newSessionToken, type Db, type SessionUser } from "@mdp/db";
import { indicatorCodeSchema, indicatorDefinitionSchema, type IndicatorDefinition } from "@mdp/shared";
import { refreshProject } from "../src/compute";
import { choiceDisplay, INDICATOR_PACKS, resolveDefinition } from "../src/packs";
import { todayInZone } from "../src/periods";
import { closeDb, countryId, describeDb, makeProject, makeUser, openDb } from "./helpers";
import * as packsRoute from "../../../web/app/api/(analytics)/analytics/indicator-packs/route";
import * as queryRoute from "../../../web/app/api/(analytics)/analytics/query/route";
import * as flowsRoute from "../../../web/app/api/(analytics)/analytics/map/flows/route";

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON response bodies are asserted structurally */
type Json = any;

describe("indicator packs (pure)", () => {
  it("resolves question names at any depth and keeps computed fields", () => {
    const def: IndicatorDefinition = {
      kind: "ratio",
      numerator: { kind: "sum", field: "men", plus: ["boys"], filter: { op: "eq", field: "movement", value: "in" } },
      denominator: { kind: "sum", field: "_subject_count", filter: { op: "and", conditions: [{ op: "exists", field: "movement" }, { op: "eq", field: "absent", value: 1 }] } },
    };
    const known: Record<string, string> = { men: "demo/men", boys: "demo/boys", movement: "demo/movement" };
    const r = resolveDefinition(def, (n) => known[n] ?? null);
    expect(r.missing).toEqual(["absent"]);
    expect(r.definition).toMatchObject({
      numerator: { field: "demo/men", plus: ["demo/boys"], filter: { field: "demo/movement", value: "in" } },
      denominator: { field: "_subject_count", filter: { conditions: [{ field: "demo/movement" }, { field: "absent" }] } },
    });
    // The pack definition is not modified.
    expect(JSON.stringify(def)).toContain('"field":"men"');
  });

  it("builds answer labels from the questionnaire, first occurrence of a repeated answer, order for short lists only", () => {
    const d = choiceDisplay([
      { name: "bus", label: { fr: "Bus", en: "Coach" } },
      { name: "foot", label: { default: "À pied" } },
      { name: "bus", label: { fr: "Autre libellé" } },
      { name: "raw", label: {} },
    ]);
    expect(d.choiceLabels).toEqual({ bus: { fr: "Bus", en: "Coach" }, foot: { fr: "À pied" }, raw: { fr: "raw" } });
    expect(d.choiceOrder).toEqual(["bus", "foot", "raw"]);
    const long = choiceDisplay(Array.from({ length: 31 }, (_, i) => ({ name: `c${i}`, label: { fr: `C ${i}` } })));
    expect(Object.keys(long.choiceLabels ?? {})).toHaveLength(31);
    expect(long.choiceOrder).toBeUndefined();
    expect(choiceDisplay([])).toEqual({});
  });

  it("ships packs whose data is consistent: unique valid codes, known roles, valid definitions, page roles that exist", () => {
    for (const pack of INDICATOR_PACKS) {
      const codes = pack.indicators.map((i) => i.code);
      expect(new Set(codes).size).toBe(codes.length);
      for (const ind of pack.indicators) {
        expect(indicatorCodeSchema.safeParse(ind.code).success).toBe(true);
        expect(Object.keys(pack.forms)).toContain(ind.form);
        const resolved = resolveDefinition(ind.definition, (n) => `group/${n}`);
        expect(indicatorDefinitionSchema.safeParse(resolved.definition).success).toBe(true);
      }
      const pages = pack.sitePages ?? {};
      const named = [pages.entries, pages.exits, pages.observed, pages.origin, pages.destination, pages.transport, pages.sex, ...(pages.ageBands ?? []).flatMap((b) => [b.female, b.male])];
      for (const code of named) if (code) expect(codes).toContain(code);
    }
  });
});

describeDb("indicator packs (project forms, route, audit)", () => {
  let db: Db;
  let cid: string;
  let projectId: string;
  let manager: SessionUser;
  let analyst: SessionUser;
  const tokens = new Map<string, string>();
  const ORIGIN = "http://localhost:3000";
  let fmr: { id: string; uid: string };
  let fms: { id: string; uid: string };

  async function login(user: SessionUser): Promise<void> {
    const { token, tokenHash } = newSessionToken();
    await db.execute(sql`INSERT INTO sessions (user_id, token_hash, expires_at, absolute_expires_at) VALUES (${user.id}::uuid, ${tokenHash}, now() + interval '1 hour', now() + interval '8 hours')`);
    tokens.set(user.id, token);
  }

  async function call(mod: Record<string, unknown>, method: "GET" | "POST", path: string, opts: { as?: SessionUser; body?: unknown } = {}): Promise<{ status: number; body: Json }> {
    const headers: Record<string, string> = {};
    if (opts.as) headers.cookie = `mdp_session=${tokens.get(opts.as.id)}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers.origin = ORIGIN;
    const req = new Request(`${ORIGIN}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    const res = await (mod[method] as (r: Request, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(req, { params: Promise.resolve({}) });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  }

  /** A form of `project` with its current questionnaire: questions as record keys (`group/name`), optionally with an answer list. */
  async function makeForm(
    project: string,
    name: string,
    questions: [path: string, list?: string][],
    choices: Record<string, [name: string, label: Record<string, string>][]> = {},
    offline = false,
  ): Promise<{ id: string; uid: string }> {
    const id = randomUUID();
    const versionId = randomUUID();
    const uid = "a" + id.slice(0, 12);
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id, source) VALUES (${id}::uuid, ${cid}::uuid, ${uid}, ${name}, ${project}::uuid, ${offline ? "xlsform" : "kobo"})`);
    await db.execute(sql`INSERT INTO form_versions (id, form_id, version_number, kobo_version_id, content, content_hash) VALUES (${versionId}::uuid, ${id}::uuid, 1, 'v1', '{}'::jsonb, 'h')`);
    await db.execute(sql`UPDATE forms SET current_version_id = ${versionId}::uuid WHERE id = ${id}::uuid`);
    let position = 0;
    for (const [path, list] of questions) {
      await db.execute(sql`INSERT INTO form_fields (form_version_id, path, name, kind, type, data_type, choice_list, position)
        VALUES (${versionId}::uuid, ${path}, ${path.split("/").at(-1) as string}, 'question', ${list ? "select_one" : "integer"}, ${list ? "select_one" : "integer"}, ${list ?? null}, ${position++})`);
    }
    for (const [list, items] of Object.entries(choices)) {
      let i = 0;
      for (const [choice, label] of items) {
        await db.execute(sql`INSERT INTO form_choices (form_version_id, list_name, name, label, position) VALUES (${versionId}::uuid, ${list}, ${choice}, ${JSON.stringify(label)}::jsonb, ${i++})`);
      }
    }
    return { id, uid };
  }

  const COUNTS = ["m2589_fmr_num_men", "m2590_fmr_num_women", "m2591_fmr_num_boys", "m2592_fmr_num_girls"].flatMap((n) => [`demographics/${n}_enter`, `demographics/${n}_leave`]);
  // The register of the fixture has no "region of destination" question.
  const FMR_QUESTIONS: [string, string?][] = [
    ["metadata/m0641_fmr_fmp_code", "nom_fmp"],
    ["mobility/m0646_fmr_mode_transport", "transport_types"],
    ["demographics/type_mouvement", "type_mouvement"],
    ...COUNTS.map((c): [string] => [c]),
    ["demographics/pays_provenance", "nationalities"],
    ["demographics/region_provenance", "region"],
    ["demographics/pays_destination", "nationalities"],
  ];
  const FMS_QUESTIONS: [string, string?][] = [
    ["metadata/m0641_fmr_fmp_code", "nom_fmp"],
    ["selection/entretien_possible", "yes_no"],
    ["demographics/age_repondant"],
    ["demographics/sexe_repondant", "sexe"],
    ["mpox/connais_mpox", "yes_no"],
  ];

  async function record(formId: string, payload: Record<string, unknown>, subjectCount: number | null): Promise<void> {
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, subject_count)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, ${cid}::uuid, ${projectId}::uuid, ${formId}::uuid, now(), 'webhook', ${JSON.stringify(payload)}::jsonb, 'x', ${todayInZone()}::date, ${subjectCount})`);
  }

  const qs = (extra: Record<string, string> = {}) => "?" + new URLSearchParams({ projectId, ...extra }).toString();
  const apply = (as: SessionUser, body: Record<string, unknown> = {}) => call(packsRoute, "POST", "/api/analytics/indicator-packs", { as, body: { projectId, pack: "dtm", ...body } });

  beforeAll(async () => {
    db = openDb();
    cid = await countryId(db);
    projectId = await makeProject(db, cid);
    manager = await makeUser(db, cid, [{ role: "project_manager", projectId }]);
    analyst = await makeUser(db, cid, [{ role: "country_analyst", projectId }]);
    for (const x of [manager, analyst]) await login(x);
    fmr = await makeForm(projectId, "Registre", FMR_QUESTIONS, {
      transport_types: [
        ["bus", { fr: "Bus", en: "Coach" }],
        ["foot", { fr: "À pied", en: "On foot" }],
      ],
    });
    fms = await makeForm(projectId, "Enquête", FMS_QUESTIONS, {
      yes_no: [
        ["yes", { fr: "Oui", en: "Yes" }],
        ["no", { fr: "Non", en: "No" }],
      ],
    });
    // Synthetic records: two groups entering (12 and 3 people), one leaving (5), one in transit (2).
    await record(fmr.id, { "demographics/type_mouvement": "entree", "mobility/m0646_fmr_mode_transport": "bus", "demographics/m2589_fmr_num_men_enter": 7, "demographics/m2590_fmr_num_women_enter": 5 }, 12);
    await record(fmr.id, { "demographics/type_mouvement": "entree", "mobility/m0646_fmr_mode_transport": "foot", "demographics/m2592_fmr_num_girls_enter": 3 }, 3);
    await record(fmr.id, { "demographics/type_mouvement": "sortie", "mobility/m0646_fmr_mode_transport": "bus", "demographics/m2589_fmr_num_men_leave": 5 }, 5);
    await record(fmr.id, { "demographics/type_mouvement": "transit", "mobility/m0646_fmr_mode_transport": "bus", "demographics/m2590_fmr_num_women_leave": 2 }, 2);
    await record(fms.id, { "selection/entretien_possible": "yes", "mpox/connais_mpox": "yes" }, 1);
    await record(fms.id, { "selection/entretien_possible": "no" }, 1);
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("requires a session and the right to configure the project", async () => {
    expect((await call(packsRoute, "GET", `/api/analytics/indicator-packs${qs()}`)).status).toBe(401);
    expect((await call(packsRoute, "GET", `/api/analytics/indicator-packs${qs()}`, { as: analyst })).status).toBe(403);
    expect((await apply(analyst)).status).toBe(403);
    expect((await call(packsRoute, "POST", "/api/analytics/indicator-packs", { as: manager, body: { projectId, pack: "unknown-pack" } })).status).toBe(404);
    expect((await call(packsRoute, "POST", "/api/analytics/indicator-packs", { as: manager, body: { projectId } })).status).toBe(422);
    expect((await apply(manager, { forms: { nope: fmr.id } })).status).toBe(422);
    expect((await apply(manager, { forms: { fmr: randomUUID() } })).status).toBe(422);
    const n = await db.execute(sql`SELECT count(*)::int AS n FROM indicators WHERE project_id = ${projectId}::uuid`);
    expect((n.rows[0] as { n: number }).n).toBe(0);
  });

  it("recognises the forms of the project from their questionnaire", async () => {
    const list = await call(packsRoute, "GET", `/api/analytics/indicator-packs${qs()}`, { as: manager });
    expect(list.status).toBe(200);
    const dtm = list.body.items.find((p: { key: string }) => p.key === "dtm");
    expect(dtm.roles).toEqual([
      { role: "fmr", label: expect.any(Object), candidates: [{ formId: fmr.id, name: "Registre", offline: false }] },
      { role: "fms", label: expect.any(Object), candidates: [{ formId: fms.id, name: "Enquête", offline: false }] },
    ]);
  });

  it("creates the indicators on the record keys of the forms, skips what the questionnaire lacks, and audits", async () => {
    const res = await apply(manager);
    expect(res.status).toBe(200);
    expect(res.body.forms).toEqual({ fmr: { formId: fmr.id, name: "Registre" }, fms: { formId: fms.id, name: "Enquête" } });
    expect(res.body.created).toEqual(expect.arrayContaining(["observed", "entries", "exits", "transit", "site_transport", "site_origin", "fmr_men", "interviews", "fms_sex", "fms_mpox_known"]));
    expect(res.body.existing).toEqual([]);
    expect(res.body.skipped).toEqual(expect.arrayContaining([
      { code: "site_destination", reason: "questions", missing: ["region_destination"] },
      { code: "fms_reason", reason: "questions", missing: ["raison_1er_deplacement"] },
    ]));
    expect(res.body.settings.sitePages).toEqual(expect.arrayContaining(["entries", "exits", "observed", "origin", "transport", "ageBands", "forms"]));
    expect(res.body.settings.sitePages).not.toContain("destination");
    expect(res.body.settings.map).toBe(true);

    const stored = await db.execute(sql`SELECT code, form_key, definition, display FROM indicators WHERE project_id = ${projectId}::uuid`);
    const byCode = new Map((stored.rows as { code: string; form_key: string; definition: Json; display: Json }[]).map((r) => [r.code, r]));
    expect(byCode.get("entries")).toMatchObject({ form_key: fmr.uid, definition: { kind: "sum", field: "_subject_count", filter: { op: "eq", field: "demographics/type_mouvement", value: "entree" } } });
    expect(byCode.get("fmr_men")?.definition).toEqual({ kind: "sum", field: "demographics/m2589_fmr_num_men_enter", plus: ["demographics/m2589_fmr_num_men_leave"] });
    expect(byCode.get("site_transport")).toMatchObject({
      definition: { kind: "breakdown", field: "mobility/m0646_fmr_mode_transport", weight: "_subject_count" },
      display: { choiceLabels: { bus: { fr: "Bus", en: "Coach" }, foot: { fr: "À pied", en: "On foot" } }, choiceOrder: ["bus", "foot"] },
    });
    expect(byCode.get("fms_mpox_known")).toMatchObject({ form_key: fms.uid, definition: { field: "mpox/connais_mpox" }, display: { questionType: "yesno", favourable: "up", choiceOrder: ["yes", "no"] } });

    const settings = await db.execute(sql`SELECT settings #> '{analytics}' AS a FROM projects WHERE id = ${projectId}::uuid`);
    expect((settings.rows[0] as { a: Json }).a).toMatchObject({
      sitePages: { entries: "entries", exits: "exits", transport: "site_transport", forms: [{ formKey: fmr.uid, name: "FMR" }, { formKey: fms.uid, name: "FMS" }] },
      map: { flows: "none" },
    });
    const audit = await db.execute(sql`SELECT action, count(*)::int AS n FROM audit_events WHERE project_id = ${projectId}::uuid GROUP BY action`);
    const counts = new Map((audit.rows as { action: string; n: number }[]).map((r) => [r.action, r.n]));
    expect(counts.get("indicator.create")).toBe(res.body.created.length);
    expect(counts.get("project.update")).toBe(1);
  });

  it("counts people, not records, once the aggregates are computed", async () => {
    await refreshProject(db, projectId);
    const value = async (indicatorId: string) => (await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId, lastDays: "3" })}`, { as: analyst })).body.value;
    expect(await value("observed")).toBe(22);
    expect(await value("entries")).toBe(15);
    expect(await value("exits")).toBe(5);
    expect(await value("transit")).toBe(2);
    expect(await value("observed_groups")).toBe(4);
    expect(await value("fmr_men")).toBe(12);
    expect(await value("interviews")).toBe(1);
  });

  it("draws no origin-destination flow for a register filled at the monitoring point, and gives no total", async () => {
    const flows = await call(flowsRoute, "GET", `/api/analytics/map/flows${qs({ direction: "in" })}`, { as: analyst });
    expect(flows.status).toBe(200);
    expect(flows.body).toMatchObject({ items: [], abroad: [], total: null, previousTotal: null });
    expect(flows.body.indicatorId).toEqual(expect.any(String));
  });

  it("adds nothing when applied again and keeps what the project already holds", async () => {
    await db.execute(sql`UPDATE indicators SET name = '{"fr":"Entrées (modifié)"}'::jsonb WHERE project_id = ${projectId}::uuid AND code = 'entries'`);
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics,sitePages,entries}', '"other_code"'::jsonb) WHERE id = ${projectId}::uuid`);
    const again = await apply(manager);
    expect(again.status).toBe(200);
    expect(again.body.created).toEqual([]);
    expect(again.body.existing).toContain("entries");
    expect(again.body.settings).toEqual({ sitePages: [], map: false });
    const kept = await db.execute(sql`SELECT (SELECT name->>'fr' FROM indicators WHERE project_id = ${projectId}::uuid AND code = 'entries') AS name, settings #>> '{analytics,sitePages,entries}' AS entries FROM projects WHERE id = ${projectId}::uuid`);
    expect(kept.rows[0]).toEqual({ name: "Entrées (modifié)", entries: "other_code" });
    const audit = await db.execute(sql`SELECT count(*)::int AS n FROM audit_events WHERE project_id = ${projectId}::uuid AND action = 'project.update'`);
    expect((audit.rows[0] as { n: number }).n).toBe(1);
  });

  it("asks which form to use when several match, and refuses a form not attached to KoBo yet", async () => {
    const other = await makeProject(db, cid);
    const boss = await makeUser(db, cid, [{ role: "project_manager", projectId: other }]);
    await login(boss);
    const post = (body: Record<string, unknown> = {}) => call(packsRoute, "POST", "/api/analytics/indicator-packs", { as: boss, body: { projectId: other, pack: "dtm", ...body } });
    const a = await makeForm(other, "Registre A", FMR_QUESTIONS);
    await makeForm(other, "Registre B", FMR_QUESTIONS);
    const ambiguous = await post();
    expect(ambiguous.status).toBe(422);
    const named = await post({ forms: { fmr: a.id } });
    expect(named.status).toBe(200);
    expect(named.body.forms).toEqual({ fmr: { formId: a.id, name: "Registre A" }, fms: null });
    expect(named.body.skipped).toContainEqual({ code: "interviews", reason: "form" });
    // A form of another project cannot be named.
    expect((await post({ forms: { fmr: a.id, fms: fms.id } })).status).toBe(422);

    const third = await makeProject(db, cid);
    const lead = await makeUser(db, cid, [{ role: "project_manager", projectId: third }]);
    await login(lead);
    await makeForm(third, "Registre importé", FMR_QUESTIONS, {}, true);
    const offline = await call(packsRoute, "POST", "/api/analytics/indicator-packs", { as: lead, body: { projectId: third, pack: "dtm" } });
    expect(offline.status).toBe(422);
    const n = await db.execute(sql`SELECT count(*)::int AS n FROM indicators WHERE project_id = ${third}::uuid`);
    expect((n.rows[0] as { n: number }).n).toBe(0);
  });
});
