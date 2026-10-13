import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attachSubmissions,
  batchCode,
  batchingRuleSchema,
  countUnbatched,
  createDataset,
  datasetHistory,
  defaultBatchingRule,
  defaultBatchingTimezone,
  getBatchingStatus,
  periodEnd,
  periodLabel,
  resolveBatchingRule,
  runBatching,
  runBatchingNow,
  runScheduledBatching,
  transitionDataset,
  updateBatchingRule,
} from "../src";
import { auditEvents } from "../src/schema";
import { datasets, datasetSubmissions } from "../src/schema-core";
import { closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb } from "./helpers";
import type { Db } from "../src/client";
import type { SessionUser } from "../src/context";

describe("batching rule (pure)", () => {
  it("has the documented defaults", () => {
    expect(defaultBatchingRule()).toEqual({
      period: "week",
      splitBy: "form",
      timezone: defaultBatchingTimezone(),
      autoCreate: true,
      initialState: "provisional",
      labelPattern: "{project}-{period}-{split}",
    });
    expect(defaultBatchingTimezone({})).toBe("Indian/Antananarivo");
    expect(defaultBatchingTimezone({ DEFAULT_TIMEZONE: "Africa/Nairobi" })).toBe("Africa/Nairobi");
    expect(defaultBatchingTimezone({ DEFAULT_TIMEZONE: "Mars/Olympus" })).toBe("Indian/Antananarivo");
  });

  it("refuses unknown zones, tokens, unsafe characters and patterns that would not keep codes distinct", () => {
    const issues = (input: unknown) => (batchingRuleSchema.safeParse(input).error?.issues ?? []).map((i) => i.path.join("."));
    expect(issues({ timezone: "Mars/Olympus" })).toEqual(["timezone"]);
    expect(issues({ labelPattern: "{project}-{periode}-{split}" })).toContain("labelPattern");
    expect(issues({ labelPattern: "LOT {period} {split}" })).toContain("labelPattern");
    expect(issues({ labelPattern: "LOT-{split}" })).toContain("labelPattern");
    expect(issues({ labelPattern: "LOT-{period}" })).toContain("labelPattern");
    expect(issues({ labelPattern: "LOT-{period}", splitBy: "none" })).toEqual([]);
    expect(issues({ labelPattern: "LOT-{start}-{split}", splitBy: "site" })).toEqual([]);
    expect(issues({ initialState: "validated" })).toEqual(["initialState"]);
  });

  it("falls back to the defaults for an invalid stored rule", () => {
    expect(resolveBatchingRule({ period: "fortnight" })).toEqual(defaultBatchingRule());
    expect(resolveBatchingRule({ period: "month" }).period).toBe("month");
    expect(resolveBatchingRule(null)).toEqual(defaultBatchingRule());
  });

  it("labels ISO weeks, months and days without language", () => {
    expect(periodLabel("week", "2026-03-02")).toBe("2026-W10");
    expect(periodLabel("week", "2026-12-28")).toBe("2026-W53");
    expect(periodLabel("week", "2024-12-30")).toBe("2025-W01");
    expect(periodLabel("month", "2026-03-01")).toBe("2026-03");
    expect(periodLabel("day", "2026-03-04")).toBe("2026-03-04");
    expect(periodEnd("week", "2026-03-02")).toBe("2026-03-08");
    expect(periodEnd("month", "2028-02-01")).toBe("2028-02-29");
    expect(periodEnd("day", "2026-03-04")).toBe("2026-03-04");
  });

  it("builds safe codes from the pattern", () => {
    const v = { project: "FMP 2026", period: "2026-W10", split: "", start: "2026-03-02", end: "2026-03-08" };
    expect(batchCode("{project}-{period}-{split}", v)).toBe("FMP-2026-2026-W10");
    expect(batchCode("{project}-{period}-{split}", { ...v, split: "aBc/12" })).toBe("FMP-2026-2026-W10-aBc-12");
    expect(batchCode("{split}", { ...v, split: "" })).toBe("LOT");
    expect(batchCode("{project}-{period}", { ...v, project: "X".repeat(80) }).length).toBeLessThanOrEqual(56);
  });
});

describeDb("automatic batching", () => {
  let db: Db;
  let countryId: string;
  let analyst: SessionUser;
  let manager: SessionUser;
  let reviewer: SessionUser;
  let project: Awaited<ReturnType<typeof makeProject>>;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "BT");
    project = await makeProject(db, countryId);
    analyst = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
    manager = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: project.id }] })).user;
    reviewer = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: project.id }] })).user;
  });
  afterAll(async () => closeDb(db));

  async function newProject() {
    const p = await makeProject(db, countryId);
    const user = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }, { role: "project_manager", projectId: p.id }] })).user;
    return { p, user };
  }
  async function newForm(projectId: string): Promise<{ id: string; uid: string }> {
    const id = randomUUID();
    const uid = `asset${id.slice(0, 8)}`;
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${id}::uuid, ${countryId}::uuid, ${uid}, 'Form', ${projectId}::uuid)`);
    return { id, uid };
  }
  async function newSite(): Promise<{ id: string; code: string }> {
    const id = randomUUID();
    const code = `S-${id.slice(0, 6)}`;
    await db.execute(
      sql`INSERT INTO sites (id, country_id, code, name, name_key, type, latitude, longitude) VALUES (${id}::uuid, ${countryId}::uuid, ${code}, 'Port', ${"port-" + id}, 'point_of_entry', -15.7, 46.3)`,
    );
    return { id, code };
  }
  async function submission(o: { projectId: string; formId: string; submittedAt: string; eventDate?: string | null; siteId?: string | null }): Promise<string> {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, site_id)
      VALUES (${id}::uuid, ${randomUUID()}::uuid, ${countryId}::uuid, ${o.projectId}::uuid, ${o.formId}::uuid, ${o.submittedAt}::timestamptz, 'webhook', '{}'::jsonb, 'x',
        ${o.eventDate ?? null}::date, ${o.siteId ?? null}::uuid)`);
    return id;
  }
  const batchesOf = (projectId: string) => db.select().from(datasets).where(eq(datasets.projectId, projectId));
  const membersOf = async (datasetId: string) =>
    (await db.select({ id: datasetSubmissions.submissionId }).from(datasetSubmissions).where(eq(datasetSubmissions.datasetId, datasetId))).map((r) => r.id).sort();
  const auditOf = (ids: string[], action: string) =>
    db.select().from(auditEvents).where(and(eq(auditEvents.action, action), inArray(auditEvents.entityId, ids)));

  it("groups unbatched submissions by ISO week and form, in provisional batches, idempotently", async () => {
    const { p, user } = await newProject();
    const a = await newForm(p.id);
    const b = await newForm(p.id);
    const a1 = await submission({ projectId: p.id, formId: a.id, submittedAt: "2026-03-03T08:00:00Z", eventDate: "2026-03-02" });
    // Sunday event date: still week 10.
    const a2 = await submission({ projectId: p.id, formId: a.id, submittedAt: "2026-03-09T08:00:00Z", eventDate: "2026-03-08" });
    // No event date: Sunday 22:30 UTC is Monday 01:30 in Antananarivo, hence week 11.
    const a3 = await submission({ projectId: p.id, formId: a.id, submittedAt: "2026-03-08T22:30:00Z", eventDate: null });
    const b1 = await submission({ projectId: p.id, formId: b.id, submittedAt: "2026-03-04T08:00:00Z", eventDate: "2026-03-04" });
    expect(await countUnbatched(db, p.id)).toBe(4);

    const res = await runBatching(db, p.id);
    expect(res).toMatchObject({ candidates: 4, attached: 4, datasets: 3 });
    expect(res.created.map((c) => c.code).sort()).toEqual([`${p.code}-2026-W10-${a.uid}`, `${p.code}-2026-W10-${b.uid}`, `${p.code}-2026-W11-${a.uid}`].sort());
    const lots = await batchesOf(p.id);
    expect(lots).toHaveLength(3);
    const w10a = lots.find((l) => l.code === `${p.code}-2026-W10-${a.uid}`)!;
    expect(w10a).toMatchObject({ state: "provisional", periodStart: "2026-03-02", periodEnd: "2026-03-08", batchSeq: 1, lastAction: "auto_created", createdBy: null });
    expect(await membersOf(w10a.id)).toEqual([a1, a2].sort());
    expect(await membersOf(lots.find((l) => l.code.includes("W11"))!.id)).toEqual([a3]);
    expect(await membersOf(lots.find((l) => l.code.includes(b.uid))!.id)).toEqual([b1]);
    expect(await countUnbatched(db, p.id)).toBe(0);

    // Audited as automatic creation (rule recorded) and attachment, with no actor for the scheduled job.
    const created = await auditOf([w10a.id], "dataset.auto_create");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorId: null, projectId: p.id, entityType: "dataset" });
    expect(created[0]!.newValue).toMatchObject({ state: "provisional", periodLabel: "2026-W10", rule: { period: "week", splitBy: "form" }, followUpOf: null, trigger: "schedule" });
    expect((await auditOf([w10a.id], "dataset.auto_attach"))[0]!.newValue).toMatchObject({ attached: 2 });

    // The history starts with the creation in its initial state: no "derived" entry.
    const history = await datasetHistory(db, user, w10a.id);
    expect(history.map((h) => h.action).sort()).toEqual(["dataset.auto_attach", "dataset.auto_create"]);
    expect(history.some((h) => h.derived)).toBe(false);

    // Second run: nothing to do, nothing audited.
    const again = await runBatching(db, p.id);
    expect(again).toMatchObject({ candidates: 0, attached: 0, created: [] });
    expect(await auditOf(lots.map((l) => l.id), "dataset.auto_create")).toHaveLength(3);
  });

  it("adds late arrivals to the open batch, never moves linked submissions, and opens a follow-up for a closed batch", async () => {
    const { p, user } = await newProject();
    const f = await newForm(p.id);
    const first = await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-03T08:00:00Z", eventDate: "2026-03-03" });
    // A submission linked by hand (manual dataset) stays where it is.
    const manual = await createDataset(db, ctxOf(user), { projectId: p.id, code: `MANUAL-${randomUUID().slice(0, 6)}` });
    const linked = await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-03T09:00:00Z", eventDate: "2026-03-03" });
    await attachSubmissions(db, ctxOf(user), manual.id, [linked]);

    await runBatching(db, p.id);
    const [lot] = (await batchesOf(p.id)).filter((l) => l.batchKey);
    expect(await membersOf(lot!.id)).toEqual([first]);
    expect(await membersOf(manual.id)).toEqual([linked]);

    // Still provisional: a late arrival joins it.
    const late = await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-10T08:00:00Z", eventDate: "2026-03-05" });
    const r1 = await runBatching(db, p.id);
    expect(r1).toMatchObject({ attached: 1, created: [] });
    expect(await membersOf(lot!.id)).toEqual([first, late].sort());
    const [reloaded] = await db.select().from(datasets).where(eq(datasets.id, lot!.id));
    expect(reloaded!.lastAction).toBe("auto_attached");

    // Under review: closed. The next late arrival goes to a follow-up batch "-2" of the same period.
    await transitionDataset(db, ctxOf(user), lot!.id, { to: "under_review" });
    const later = await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-12T08:00:00Z", eventDate: "2026-03-06" });
    const r2 = await runBatching(db, p.id);
    expect(r2.created).toEqual([{ id: expect.any(String), code: `${lot!.code}-2`, followUpOf: lot!.code }]);
    expect(await membersOf(lot!.id)).toEqual([first, late].sort());
    const followUp = r2.created[0]!.id;
    expect(await membersOf(followUp)).toEqual([later]);
    const [fu] = await db.select().from(datasets).where(eq(datasets.id, followUp));
    expect(fu).toMatchObject({ batchKey: lot!.batchKey, batchSeq: 2, periodStart: "2026-03-02", state: "provisional" });
    const trace = await auditOf([lot!.id], "dataset.auto_followup");
    expect(trace).toHaveLength(1);
    expect(trace[0]!.newValue).toMatchObject({ followUpId: followUp, followUpCode: `${lot!.code}-2`, attached: 1, closedState: "under_review" });

    // Another late arrival joins the open follow-up, not a third batch.
    const last = await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-13T08:00:00Z", eventDate: "2026-03-07" });
    expect((await runBatching(db, p.id)).created).toEqual([]);
    expect(await membersOf(followUp)).toEqual([later, last].sort());
  });

  it("applies a monthly rule without split, in the Ingested state, with the site split label for records without site", async () => {
    const { p, user } = await newProject();
    const f = await newForm(p.id);
    const site = await newSite();
    await updateBatchingRule(db, ctxOf(user), p.id, { period: "month", splitBy: "none", initialState: "ingested", labelPattern: "{project}-{period}" });
    await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-03T08:00:00Z", eventDate: "2026-03-03" });
    await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-30T08:00:00Z", eventDate: "2026-03-30" });
    const res = await runBatching(db, p.id, { ctx: ctxOf(user) });
    expect(res.created.map((c) => c.code)).toEqual([`${p.code}-2026-03`]);
    const [lot] = await batchesOf(p.id);
    expect(lot).toMatchObject({ state: "ingested", periodStart: "2026-03-01", periodEnd: "2026-03-31", periodLabel: "2026-03-01 / 2026-03-31", createdBy: user.id });
    expect((await auditOf([lot!.id], "dataset.auto_create"))[0]).toMatchObject({ actorId: user.id });
    expect((await auditOf([lot!.id], "dataset.auto_create"))[0]!.newValue).toMatchObject({ trigger: "manual", rule: { period: "month" } });

    // Changing the rule never touches existing batches; new submissions follow the new rule.
    await updateBatchingRule(db, ctxOf(user), p.id, { period: "day", splitBy: "site", labelPattern: "{period}-{split}" });
    await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-31T08:00:00Z", eventDate: "2026-03-31", siteId: site.id });
    await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-03-31T09:00:00Z", eventDate: "2026-03-31" });
    const codes = (await runBatching(db, p.id)).created.map((c) => c.code).sort();
    expect(codes).toEqual([`2026-03-31-${site.code}`, "2026-03-31-NA"].sort());
    expect(await membersOf(lot!.id)).toHaveLength(2);
  });

  it("checks permissions server-side and validates the rule", async () => {
    const status = await getBatchingStatus(db, ctxOf(manager), project.id);
    expect(status).toMatchObject({ isDefault: true, canConfigure: true, rule: defaultBatchingRule() });
    expect((await getBatchingStatus(db, ctxOf(analyst), project.id)).canConfigure).toBe(false);
    await expect(getBatchingStatus(db, ctxOf(reviewer), project.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(runBatchingNow(db, ctxOf(reviewer), project.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(updateBatchingRule(db, ctxOf(analyst), project.id, { period: "day" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(updateBatchingRule(db, ctxOf(manager), project.id, { labelPattern: "{period}" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(updateBatchingRule(db, ctxOf(manager), project.id, { timezone: "Mars/Olympus" })).rejects.toMatchObject({ code: "validation_failed" });
    const updated = await updateBatchingRule(db, ctxOf(manager), project.id, { autoCreate: false });
    expect(updated).toMatchObject({ isDefault: false, rule: { autoCreate: false, period: "week" } });
    const [ev] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "dataset_batching.rule_update"), eq(auditEvents.entityId, project.id)));
    expect(ev).toMatchObject({ actorId: manager.id, previousValue: null });
    expect(ev!.newValue).toMatchObject({ autoCreate: false });
    const run = await runBatchingNow(db, ctxOf(analyst), project.id);
    expect(run).toMatchObject({ projectId: project.id, unbatched: 0 });
  });

  it("skips projects whose automatic run is off unless forced", async () => {
    const { p, user } = await newProject();
    const f = await newForm(p.id);
    await submission({ projectId: p.id, formId: f.id, submittedAt: "2026-04-01T08:00:00Z", eventDate: "2026-04-01" });
    await updateBatchingRule(db, ctxOf(user), p.id, { autoCreate: false });
    expect((await runScheduledBatching(db, { projectId: p.id })).results).toEqual([]);
    expect(await countUnbatched(db, p.id)).toBe(1);
    const forced = await runScheduledBatching(db, { projectId: p.id, force: true });
    expect(forced.errors).toEqual([]);
    expect(forced.results[0]).toMatchObject({ attached: 1 });
    expect(await countUnbatched(db, p.id)).toBe(0);
  });

  it("serialises concurrent runs: every submission is attached exactly once", async () => {
    const { p } = await newProject();
    const f = await newForm(p.id);
    for (let i = 0; i < 20; i++) await submission({ projectId: p.id, formId: f.id, submittedAt: `2026-05-0${1 + (i % 9)}T08:00:00Z`, eventDate: null });
    const runs = await Promise.all([runBatching(db, p.id), runBatching(db, p.id), runBatching(db, p.id)]);
    expect(runs.reduce((n, r) => n + r.attached, 0)).toBe(20);
    expect(await countUnbatched(db, p.id)).toBe(0);
    const lots = await batchesOf(p.id);
    expect(new Set(lots.map((l) => l.batchKey)).size).toBe(lots.length);
  });
});
