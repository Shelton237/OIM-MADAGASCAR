import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { RETENTION_DEFAULTS } from "@mdp/shared";
import { type Db } from "../src/client";
import { eraseSubmission, findSubmissions, listRetentionPolicies, minimisePayload, putRetentionPolicy, referencedFieldPaths, runRetentionPurge } from "../src/retention";
import { closeDb, describeDb, ensureCountry, makeProject, makeUser, openDb } from "./helpers";

describe("minimisation (pure)", () => {
  it("collects the question paths named by normalisation and indicator definitions", () => {
    const paths = referencedFieldPaths(
      { time: { field: "date_obs" }, place: { regionField: "lieu/region", districtField: "lieu/district" }, subject: { countField: "count(menage)", attributes: { sex: "sexe_resp" } }, excludeFields: ["nom"] },
      { definition: { kind: "sum", field: "personnes", filter: { op: "eq", field: "sexe", value: "f" } }, drilldownFields: ["transport"] },
    );
    expect([...paths].sort()).toEqual(["date_obs", "lieu/district", "lieu/region", "menage", "personnes", "sexe", "sexe_resp", "transport"]);
  });

  it("keeps KoBo identifiers and referenced questions only, inside repeats too", () => {
    const payload = {
      _uuid: "u-1",
      _id: 12,
      _submission_time: "2026-03-01T10:00:00",
      start: "2026-03-01T09:00:00",
      "lieu/region": "analamanga",
      nom_complet: "Synthetic Name",
      telephone: "000",
      personnes: 4,
      menage: [{ "menage/age": 30, "menage/nom": "Synthetic" }],
      _geolocation: [-18.9, 47.5],
    };
    const out = minimisePayload(payload, new Set(["lieu/region", "personnes", "menage/age"]));
    expect(out).toEqual({ _uuid: "u-1", _id: 12, _submission_time: "2026-03-01T10:00:00", start: "2026-03-01T09:00:00", "lieu/region": "analamanga", personnes: 4, menage: [{ "menage/age": 30 }] });
  });
});

describeDb("retention policies, purge and erasure (0078)", () => {
  let db: Db;
  let countryId: string;
  let projectId: string;
  let formId: string;
  let admin: Awaited<ReturnType<typeof makeUser>>;
  const ctx = () => ({ actor: admin.user, ip: "203.0.113.7", requestId: "test-retention" });

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "TR");
    projectId = (await makeProject(db, countryId)).id;
    admin = await makeUser(db, countryId, { roles: [{ role: "administrator" }] });
    const f = await db.execute<{ id: string }>(sql`
      INSERT INTO forms (country_id, asset_uid, name, project_id, normalisation)
      VALUES (${countryId}::uuid, ${`a${randomUUID().slice(0, 8)}`}, 'Retention form', ${projectId}::uuid, ${JSON.stringify({ place: { regionField: "lieu/region" } })}::jsonb)
      RETURNING id`);
    formId = f.rows[0]!.id;
  });
  afterAll(async () => closeDb(db));

  async function insertSubmission(o: { submittedAt: string; payload: Record<string, unknown>; supersededDaysAgo?: number; koboId?: number; collectedBy?: string }) {
    const id = randomUUID();
    const koboUuid = randomUUID();
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, kobo_id, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, collected_by, latitude, longitude,
                               superseded_by, superseded_at)
      VALUES (${id}::uuid, ${koboUuid}::uuid, ${o.koboId ?? null}, ${countryId}::uuid, ${projectId}::uuid, ${formId}::uuid, ${o.submittedAt}::timestamptz, 'catchup',
              ${JSON.stringify({ _uuid: koboUuid, ...o.payload })}::jsonb, 'sha', ${o.collectedBy ?? "Synthetic Enumerator"}, -18.9, 47.5,
              ${o.supersededDaysAgo !== undefined ? randomUUID() : null}::uuid,
              ${o.supersededDaysAgo !== undefined ? new Date(Date.now() - o.supersededDaysAgo * 86_400_000).toISOString() : null}::timestamptz)`);
    return { id, koboUuid };
  }
  const row = async (id: string) =>
    (await db.execute<{ payload: Record<string, unknown>; payload_purge_kind: string | null; collected_by: string | null; latitude: number | null }>(sql`SELECT payload, payload_purge_kind, collected_by, latitude FROM submissions WHERE id = ${id}::uuid`)).rows[0]!;

  it("lists defaults, saves a project policy with an audit event and validates the range in the database", async () => {
    const before = await listRetentionPolicies(db, countryId);
    expect(before.defaults).toEqual(RETENTION_DEFAULTS);
    expect(before.items.find((i) => i.projectId === projectId)).toMatchObject({ isDefault: true, policy: RETENTION_DEFAULTS });
    const saved = await putRetentionPolicy(db, ctx(), { projectId, supersededPayloadDays: 30 });
    expect(saved).toMatchObject({ isDefault: false, policy: { ...RETENTION_DEFAULTS, supersededPayloadDays: 30 } });
    const audit = await db.execute<{ previous_value: { supersededPayloadDays: number }; new_value: { supersededPayloadDays: number } }>(
      sql`SELECT previous_value, new_value FROM audit_events WHERE action = 'retention.policy.update' AND entity_id = ${projectId} ORDER BY id DESC LIMIT 1`,
    );
    expect(audit.rows[0]).toMatchObject({ previous_value: { supersededPayloadDays: 180 }, new_value: { supersededPayloadDays: 30 } });
    await expect(putRetentionPolicy(db, { ...ctx(), actor: { ...admin.user, countryId: randomUUID() } }, { projectId, aiLogDays: 10 })).rejects.toMatchObject({ code: "not_found" });
  });

  it("erases superseded payloads after the project delay, minimises old live payloads and keeps recent ones", async () => {
    const oldReplaced = await insertSubmission({ submittedAt: "2025-01-10T08:00:00Z", payload: { "lieu/region": "r1", nom: "Synthetic" }, supersededDaysAgo: 40 });
    const recentReplaced = await insertSubmission({ submittedAt: "2025-01-11T08:00:00Z", payload: { "lieu/region": "r1" }, supersededDaysAgo: 5 });
    const oldLive = await insertSubmission({ submittedAt: "2024-01-15T08:00:00Z", payload: { "lieu/region": "r2", nom: "Synthetic", telephone: "000" } });
    const recentLive = await insertSubmission({ submittedAt: new Date().toISOString(), payload: { "lieu/region": "r3", nom: "Synthetic" } });
    await putRetentionPolicy(db, ctx(), { projectId, supersededPayloadDays: 30, rawPayloadMonths: 12 });
    const counts = await runRetentionPurge(db, { batchSize: 1 });
    expect(counts.supersededErased).toBeGreaterThan(0);
    expect(await row(oldReplaced.id)).toMatchObject({ payload: {}, payload_purge_kind: "erased", collected_by: null });
    expect((await row(recentReplaced.id)).payload_purge_kind).not.toBe("erased");
    const live = await row(oldLive.id);
    expect(live.payload_purge_kind).toBe("minimised");
    expect(live.payload).toEqual({ _uuid: oldLive.koboUuid, "lieu/region": "r2" });
    expect(live.collected_by).toBeNull();
    expect(await row(recentLive.id)).toMatchObject({ payload_purge_kind: null, collected_by: "Synthetic Enumerator" });
    const audit = await db.execute<{ new_value: Record<string, number> }>(sql`SELECT new_value FROM audit_events WHERE action = 'retention.purge' ORDER BY id DESC LIMIT 1`);
    expect(audit.rows[0]!.new_value).toMatchObject({ supersededErased: counts.supersededErased, minimised: counts.minimised });
    // Idempotent: nothing left to do for these rows.
    const again = await runRetentionPurge(db);
    expect(again.minimised).toBe(0);
  });

  it("applies the deployment default to a project without a saved policy, and 0 keeps everything (ADR-0027)", async () => {
    const other = (await makeProject(db, countryId)).id;
    const f = await db.execute<{ id: string }>(sql`
      INSERT INTO forms (country_id, asset_uid, name, project_id, normalisation)
      VALUES (${countryId}::uuid, ${`a${randomUUID().slice(0, 8)}`}, 'Default policy form', ${other}::uuid, ${JSON.stringify({ place: { regionField: "lieu/region" } })}::jsonb)
      RETURNING id`);
    const id = randomUUID();
    const koboUuid = randomUUID();
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, collected_by)
      VALUES (${id}::uuid, ${koboUuid}::uuid, ${countryId}::uuid, ${other}::uuid, ${f.rows[0]!.id}::uuid, ${new Date(Date.now() - 30 * 30 * 86_400_000).toISOString()}::timestamptz, 'catchup',
              ${JSON.stringify({ _uuid: koboUuid, "lieu/region": "r9", nom: "Synthetic Default" })}::jsonb, 'sha', 'Synthetic Enumerator')`);
    const listed = await listRetentionPolicies(db, countryId, { ...RETENTION_DEFAULTS, rawPayloadMonths: 24 });
    expect(listed.items.find((i) => i.projectId === other)).toMatchObject({ isDefault: true, policy: { rawPayloadMonths: 24 } });

    // RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT=0: the project without a policy keeps its payloads.
    const kept = await runRetentionPurge(db, { defaults: { ...RETENTION_DEFAULTS, rawPayloadMonths: null } });
    expect(kept.projectsOnDefaults).toBeGreaterThan(0);
    expect((await row(id)).payload_purge_kind).toBeNull();

    // Default of 24 months: the 30-month-old payload is minimised, and the audit event says under which defaults.
    const counts = await runRetentionPurge(db, { defaults: { ...RETENTION_DEFAULTS, rawPayloadMonths: 24 } });
    expect(counts.minimisedByDefault).toBeGreaterThanOrEqual(1);
    expect(await row(id)).toMatchObject({ payload: { _uuid: koboUuid, "lieu/region": "r9" }, payload_purge_kind: "minimised", collected_by: null });
    const audit = await db.execute<{ new_value: Record<string, unknown> }>(sql`SELECT new_value FROM audit_events WHERE action = 'retention.purge' ORDER BY id DESC LIMIT 1`);
    expect(audit.rows[0]!.new_value).toMatchObject({ minimisedByDefault: counts.minimisedByDefault, defaults: { rawPayloadMonths: 24 } });
    // A saved policy with "keep" wins over the deployment default.
    await putRetentionPolicy(db, ctx(), { projectId: other, rawPayloadMonths: null });
    expect((await listRetentionPolicies(db, countryId)).items.find((i) => i.projectId === other)).toMatchObject({ isDefault: false, policy: { rawPayloadMonths: null } });
  });

  it("deletes expired AI logs, processed notifications and expired inbox bodies, and keeps the others", async () => {
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const ai = await db.execute<{ id: string }>(sql`
      INSERT INTO ai_payload_logs (country_id, project_id, endpoint, model, payload, payload_sha256, created_at)
      VALUES (${countryId}::uuid, ${projectId}::uuid, 'https://ai.example.test', 'm', '{}'::jsonb, 'h', ${old}::timestamptz),
             (${countryId}::uuid, ${projectId}::uuid, 'https://ai.example.test', 'm', '{}'::jsonb, 'h', now())
      RETURNING id`);
    await db.execute(sql`
      INSERT INTO notification_outbox (country_id, project_id, user_id, event, payload, status, created_at)
      VALUES (${countryId}::uuid, ${projectId}::uuid, ${admin.user.id}::uuid, 'test_old', '{}'::jsonb, 'sent', ${old}::timestamptz),
             (${countryId}::uuid, ${projectId}::uuid, ${admin.user.id}::uuid, 'test_pending', '{}'::jsonb, 'pending', ${old}::timestamptz)`);
    await db.execute(sql`
      INSERT INTO ingestion_inbox (country_id, kobo_uuid, payload, expires_at)
      VALUES (${countryId}::uuid, ${randomUUID()}::uuid, '{}'::jsonb, now() - interval '1 hour'),
             (${countryId}::uuid, ${randomUUID()}::uuid, '{}'::jsonb, now() + interval '1 day')`);
    const counts = await runRetentionPurge(db);
    expect(counts.aiLogsDeleted).toBeGreaterThan(0);
    expect(counts.notificationsDeleted).toBeGreaterThan(0);
    expect(counts.inboxDeleted).toBeGreaterThan(0);
    const ids = ai.rows.map((r) => r.id);
    const left = await db.execute<{ id: string }>(sql`SELECT id FROM ai_payload_logs WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[])`);
    expect(left.rows.map((r) => r.id)).toEqual([ids[1]]);
    const events = await db.execute<{ event: string }>(sql`SELECT event FROM notification_outbox WHERE project_id = ${projectId}::uuid ORDER BY event`);
    expect(events.rows.map((r) => r.event)).toEqual(["test_pending"]);
    const inbox = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE country_id = ${countryId}::uuid`);
    expect(Number(inbox.rows[0]!.n)).toBe(1);
  });

  it("finds and erases every revision of one KoBo submission, audited with the reason, never the content", async () => {
    const s = await insertSubmission({ submittedAt: "2026-02-01T08:00:00Z", payload: { "lieu/region": "r1", nom: "Synthetic" }, koboId: 987654 });
    await db.execute(sql`INSERT INTO ingestion_inbox (country_id, kobo_uuid, payload) VALUES (${countryId}::uuid, ${s.koboUuid}::uuid, '{"nom":"Synthetic"}'::jsonb)`);
    const found = await findSubmissions(db, countryId, { koboId: 987654 });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: s.id, koboUuid: s.koboUuid, live: true, payloadPurgeKind: null });
    expect(JSON.stringify(found)).not.toContain("Synthetic");
    expect(await findSubmissions(db, randomUUID(), { koboUuid: s.koboUuid })).toEqual([]);

    const r = await eraseSubmission(db, ctx(), { koboUuid: s.koboUuid, reason: "Request REF-001" });
    expect(r.erased).toBe(1);
    expect(r.submissions[0]).toMatchObject({ payloadPurgeKind: "erased" });
    expect(await row(s.id)).toMatchObject({ payload: {}, collected_by: null, latitude: null });
    const inbox = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ingestion_inbox WHERE kobo_uuid = ${s.koboUuid}::uuid`);
    expect(Number(inbox.rows[0]!.n)).toBe(0);
    const audit = await db.execute<{ new_value: Record<string, unknown> }>(sql`SELECT new_value FROM audit_events WHERE action = 'retention.erase_submission' AND entity_id = ${s.koboUuid}`);
    expect(audit.rows[0]!.new_value).toMatchObject({ reason: "Request REF-001", submissions: 1, inboxDeleted: 1 });
    expect(JSON.stringify(audit.rows[0])).not.toContain("Synthetic");
    await expect(eraseSubmission(db, ctx(), { koboUuid: randomUUID(), reason: "Request REF-002" })).rejects.toMatchObject({ code: "not_found" });
  });
});
