import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyCorrectionRule,
  assertAnalysisAllowed,
  attachSubmissions,
  createComment,
  createDataset,
  datasetHistory,
  datasetSummary,
  exportDatasetForRegionalReview,
  getDataset,
  getNotificationPreferences,
  getWorkflowConfig,
  recordRegionalDecision,
  listDatasets,
  listExportableSubmissionIds,
  listThreads,
  recordCorrection,
  runNotificationDispatch,
  setNotificationPreferences,
  type ChannelAdapter,
  type OutboundMessage,
  setThreadResolved,
  transitionDataset,
  updateWorkflowConfig,
} from "../src";
import { auditEvents } from "../src/schema";
import { comments, datasets, notificationOutbox } from "../src/schema-core";
import { closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb, reload } from "./helpers";
import type { Db } from "../src/client";
import type { SessionUser } from "../src/context";

describeDb("validation workflow", () => {
  let db: Db;
  let countryId: string;
  let project: Awaited<ReturnType<typeof makeProject>>;
  let other: Awaited<ReturnType<typeof makeProject>>;
  let analyst: SessionUser;
  let reviewer: SessionUser;
  let manager: SessionUser;
  let admin: SessionUser;
  let outsider: SessionUser;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "WF");
    project = await makeProject(db, countryId, undefined, { levels: 2 });
    other = await makeProject(db, countryId, undefined, { levels: 2 });
    analyst = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
    reviewer = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: project.id }] })).user;
    manager = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: project.id }] })).user;
    admin = (await makeUser(db, countryId, { roles: [{ role: "administrator" }] })).user;
    outsider = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: other.id }] })).user;
  });
  afterAll(async () => closeDb(db));

  const code = () => `L-${randomUUID().slice(0, 8)}`;
  async function newDataset(submissions = 2) {
    const d = await createDataset(db, ctxOf(analyst), { projectId: project.id, code: code(), periodLabel: "S11" });
    const ids = Array.from({ length: submissions }, () => randomUUID());
    if (ids.length) await attachSubmissions(db, ctxOf(analyst), d.id, ids);
    return { d, ids };
  }
  async function move(user: SessionUser, id: string, to: string, reason?: string) {
    return transitionDataset(db, ctxOf(user), id, { to: to as never, reason });
  }
  async function toState(id: string, target: "provisional" | "under_review" | "validated" | "published") {
    await move(analyst, id, "provisional");
    if (target === "provisional") return;
    await move(analyst, id, "under_review");
    if (target === "under_review") return;
    await move(reviewer, id, "validated");
    if (target === "validated") return;
    await move(manager, id, "published");
  }
  // Identity order: rows written in one transaction share occurred_at, and a heap scan has no stable order.
  const audit = (id: string) => db.select().from(auditEvents).where(eq(auditEvents.entityId, id)).orderBy(asc(auditEvents.id));

  describe("datasets", () => {
    it("creates a dataset in the Ingested state, audited, with the country of the project", async () => {
      const { d } = await newDataset();
      expect(d.state).toBe("ingested");
      expect((await getDataset(db, ctxOf(analyst), d.id)).submissionCount).toBe(2);
      expect(d.provisional).toBe(true);
      const ev = (await audit(d.id)).map((e) => e.action);
      expect(ev).toContain("dataset.create");
      expect(ev).toContain("dataset.submissions_attach");
    });

    it("refuses duplicate codes, non-members and reviewers creating datasets", async () => {
      const c = code();
      await createDataset(db, ctxOf(analyst), { projectId: project.id, code: c });
      await expect(createDataset(db, ctxOf(analyst), { projectId: project.id, code: c })).rejects.toMatchObject({ code: "conflict" });
      await expect(createDataset(db, ctxOf(outsider), { projectId: project.id, code: code() })).rejects.toMatchObject({ code: "not_found" });
      await expect(createDataset(db, ctxOf(reviewer), { projectId: project.id, code: code() })).rejects.toMatchObject({ code: "forbidden" });
    });

    it("links a submission to one dataset only and never into a validated dataset", async () => {
      const { d, ids } = await newDataset(1);
      const again = await attachSubmissions(db, null, d.id, ids);
      expect(again).toEqual({ attached: 0, alreadyLinked: ids });
      const { d: other2 } = await newDataset(0);
      expect((await attachSubmissions(db, null, other2.id, ids)).alreadyLinked).toEqual(ids);
      await toState(d.id, "validated");
      await expect(attachSubmissions(db, null, d.id, [randomUUID()])).rejects.toMatchObject({ code: "invalid_transition" });
    });

    it("hides states according to the role (SRS 6.2) and other projects", async () => {
      const { d } = await newDataset();
      // Ingested: analyst only.
      await expect(getDataset(db, ctxOf(reviewer), d.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(getDataset(db, ctxOf(manager), d.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(getDataset(db, ctxOf(outsider), d.id)).rejects.toMatchObject({ code: "not_found" });
      expect((await getDataset(db, ctxOf(admin), d.id)).id).toBe(d.id);
      const list = async (u: SessionUser) => (await listDatasets(db, u, { projectId: project.id, limit: 200, offset: 0 })).items.map((i) => i.id);
      expect(await list(analyst)).toContain(d.id);
      expect(await list(reviewer)).not.toContain(d.id);
      await move(analyst, d.id, "provisional");
      expect(await list(reviewer)).toContain(d.id);
      expect(await list(manager)).not.toContain(d.id);
      await move(analyst, d.id, "under_review");
      await move(reviewer, d.id, "validated");
      expect(await list(manager)).toContain(d.id);
      expect(await list(outsider)).toEqual([]);
    });

    it("summarises per state without revealing hidden states", async () => {
      await newDataset();
      const a = await datasetSummary(db, analyst, project.id);
      const m = await datasetSummary(db, manager, project.id);
      expect(a.states.some((s) => s.state === "ingested")).toBe(true);
      expect(m.states.some((s) => s.state === "ingested")).toBe(false);
    });

    it("limits the list and the counters to the batches whose period overlaps the days asked, and searches by code", async () => {
      const p = await makeProject(db, countryId, undefined, { levels: 2 });
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      await createDataset(db, ctxOf(a), { projectId: p.id, code: "MAR", periodStart: "2026-03-02", periodEnd: "2026-03-08" });
      await createDataset(db, ctxOf(a), { projectId: p.id, code: "APR", periodStart: "2026-04-06", periodEnd: "2026-04-12" });
      const undated = await createDataset(db, ctxOf(a), { projectId: p.id, code: "UND" });
      const codes = async (period: { from?: string; to?: string }) => (await listDatasets(db, a, { projectId: p.id, limit: 200, offset: 0, ...period })).items.map((i) => i.code).sort();
      expect(await codes({})).toEqual(["APR", "MAR", "UND"]);
      // A batch without a dated period is always listed: it cannot be said to be outside the period.
      expect(await codes({ from: "2026-03-01", to: "2026-03-31" })).toEqual(["MAR", "UND"]);
      // Both days are included.
      expect(await codes({ from: "2026-03-08", to: "2026-04-06" })).toEqual(["APR", "MAR", "UND"]);
      expect(await codes({ from: "2026-05-01" })).toEqual(["UND"]);
      const counted = async (period: { from?: string; to?: string }) => (await datasetSummary(db, a, p.id, period)).states.reduce((n, s) => n + s.datasets, 0);
      expect(await counted({})).toBe(3);
      expect(await counted({ from: "2026-03-01", to: "2026-03-31" })).toBe(2);
      expect((await listDatasets(db, a, { projectId: p.id, q: "mar", limit: 200, offset: 0 })).items.map((i) => i.code)).toEqual(["MAR"]);
      // A batch without usable records names no source form.
      expect((await getDataset(db, ctxOf(a), undated.id)).sources).toEqual([]);
    });
  });

  describe("transitions", () => {
    it("walks the default path with the right roles and audits every step", async () => {
      const { d } = await newDataset();
      await move(analyst, d.id, "provisional");
      await move(analyst, d.id, "under_review");
      const validated = await move(reviewer, d.id, "validated");
      expect(validated.state).toBe("validated");
      expect(validated.provisional).toBe(false);
      expect(validated.exportable).toBe(true);
      const published = await move(manager, d.id, "published");
      expect(published.state).toBe("published");
      expect(published.version).toBe(5);
      const hist = await datasetHistory(db, ctxOf(manager).actor, d.id);
      const steps = hist.filter((h) => h.action === "dataset.transition").map((h) => `${h.from}>${h.to}`).reverse();
      expect(steps).toEqual(["ingested>provisional", "provisional>under_review", "under_review>validated", "validated>published"]);
    });

    it("refuses forbidden transitions (invalid_transition) without changing the state or auditing", async () => {
      const { d } = await newDataset();
      const before = (await audit(d.id)).length;
      await expect(move(analyst, d.id, "validated")).rejects.toMatchObject({ code: "invalid_transition" });
      await expect(move(analyst, d.id, "published")).rejects.toMatchObject({ code: "invalid_transition" });
      await expect(move(analyst, d.id, "ingested")).rejects.toMatchObject({ code: "invalid_transition" });
      expect((await getDataset(db, ctxOf(analyst), d.id)).state).toBe("ingested");
      expect((await audit(d.id)).length).toBe(before);
    });

    it("refuses an insufficient role", async () => {
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      await expect(move(analyst, d.id, "validated")).rejects.toMatchObject({ code: "forbidden" });
      await expect(move(manager, d.id, "validated")).rejects.toMatchObject({ code: "not_found" }); // cannot see under-review data
      await expect(move(admin, d.id, "validated")).rejects.toMatchObject({ code: "forbidden" });
      await expect(move(outsider, d.id, "validated")).rejects.toMatchObject({ code: "not_found" });
      await move(reviewer, d.id, "validated");
      await expect(move(reviewer, d.id, "published")).rejects.toMatchObject({ code: "forbidden" });
    });

    it("requires a reason to reject and records it in the audit log", async () => {
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      await expect(move(reviewer, d.id, "rejected")).rejects.toMatchObject({ code: "validation_failed" });
      const r = await move(reviewer, d.id, "rejected", "Wrong period");
      expect(r.state).toBe("rejected");
      expect(r.note).toBe("Wrong period");
      const ev = (await audit(d.id)).find((e) => e.action === "dataset.transition" && (e.newValue as { state: string }).state === "rejected");
      expect(ev?.newValue).toMatchObject({ reason: "Wrong period" });
      expect(ev?.actorId).toBe(reviewer.id);
      expect(ev?.previousValue).toMatchObject({ state: "under_review" });
      // Rejected data goes back to the country office.
      await move(analyst, d.id, "provisional");
    });

    it("detects concurrent updates through the version", async () => {
      const { d } = await newDataset();
      await expect(transitionDataset(db, ctxOf(analyst), d.id, { to: "provisional", expectedVersion: 99 })).rejects.toMatchObject({
        code: "conflict",
        details: { reason: "version_mismatch", currentVersion: 1 },
      });
      await transitionDataset(db, ctxOf(analyst), d.id, { to: "provisional", expectedVersion: 1 });
      await expect(transitionDataset(db, ctxOf(analyst), d.id, { to: "under_review", expectedVersion: 1 })).rejects.toMatchObject({ code: "conflict" });
    });

    it("exposes only the transitions the caller may perform", async () => {
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      expect((await getDataset(db, ctxOf(reviewer), d.id)).allowedTransitions.map((t) => t.to).sort()).toEqual(["rejected", "validated"]);
      expect((await getDataset(db, ctxOf(analyst), d.id)).allowedTransitions).toEqual([]);
    });

    it("applies the per-project configuration, which only authorised roles may change", async () => {
      const p = await makeProject(db, countryId, undefined, { levels: 2 });
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      const r = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: p.id }] })).user;
      const pm = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: p.id }] })).user;
      const cfg = {
        transitions: [
          { from: "ingested", to: "under_review", roles: ["country_analyst"], requireReason: false },
          { from: "under_review", to: "validated", roles: ["administrator"], requireReason: false },
        ],
        exportableStates: ["validated", "published", "provisional"],
        blockOnOpenThreads: false,
      } as never;
      await expect(updateWorkflowConfig(db, ctxOf(r), p.id, cfg)).rejects.toMatchObject({ code: "forbidden" });
      await expect(updateWorkflowConfig(db, ctxOf(a), p.id, cfg)).rejects.toMatchObject({ code: "forbidden" });
      await expect(updateWorkflowConfig(db, ctxOf(pm), p.id, { transitions: [{ from: "ingested", to: "ingested", roles: ["administrator"] }], exportableStates: [] } as never)).rejects.toMatchObject({ code: "validation_failed" });
      await updateWorkflowConfig(db, ctxOf(pm), p.id, cfg as never);
      const ev = await db.select().from(auditEvents).where(eq(auditEvents.entityId, p.id));
      expect(ev.some((e) => e.action === "workflow.config_update" && e.previousValue && e.newValue)).toBe(true);

      const d = await createDataset(db, ctxOf(a), { projectId: p.id, code: "X1" });
      await expect(transitionDataset(db, ctxOf(a), d.id, { to: "provisional" })).rejects.toMatchObject({ code: "invalid_transition" });
      await transitionDataset(db, ctxOf(a), d.id, { to: "under_review" });
      await expect(transitionDataset(db, ctxOf(r), d.id, { to: "validated" })).rejects.toMatchObject({ code: "forbidden" });
      const adminCtx = ctxOf((await makeUser(db, countryId, { roles: [{ role: "administrator" }] })).user);
      expect((await transitionDataset(db, adminCtx, d.id, { to: "validated" })).state).toBe("validated");
    });

    it("can block validation while threads are unresolved", async () => {
      const p = await makeProject(db, countryId, undefined, { levels: 2 });
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      const r = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: p.id }] })).user;
      const pm = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: p.id }] })).user;
      const { defaultWorkflowConfig } = await import("@mdp/shared");
      await updateWorkflowConfig(db, ctxOf(pm), p.id, { ...defaultWorkflowConfig(2), blockOnOpenThreads: true });
      const d = await createDataset(db, ctxOf(a), { projectId: p.id, code: "B1" });
      await transitionDataset(db, ctxOf(a), d.id, { to: "provisional" });
      await transitionDataset(db, ctxOf(a), d.id, { to: "under_review" });
      const thread = (await createComment(db, ctxOf(r), d.id, { body: "Check this", level: "dataset", mentions: [] })) as { id: string };
      await expect(transitionDataset(db, ctxOf(r), d.id, { to: "validated" })).rejects.toMatchObject({ details: { reason: "unresolved_threads" } });
      expect((await getDataset(db, ctxOf(r), d.id)).blockers).toEqual([{ code: "unresolved_threads", count: 1 }]);
      await setThreadResolved(db, ctxOf(r), thread.id, true);
      expect((await transitionDataset(db, ctxOf(r), d.id, { to: "validated" })).state).toBe("validated");
    });
  });

  describe("post-validation correction (R-VW-5)", () => {
    it("returns a validated dataset to review, with trace, never silently", async () => {
      const { d, ids } = await newDataset();
      await toState(d.id, "validated");
      const res = await recordCorrection(db, ctxOf(analyst), d.id, {
        submissionId: ids[0]!,
        field: "cases",
        previousValue: 3,
        newValue: 4,
        reason: "Typo",
      });
      expect(res).toMatchObject({ reopened: true, state: "under_review" });
      const now = await getDataset(db, ctxOf(analyst), d.id);
      expect(now.state).toBe("under_review");
      expect(now.exportable).toBe(false);
      const ev = await audit(d.id);
      const corrected = ev.find((e) => e.action === "dataset.record_corrected");
      expect(corrected?.previousValue).toMatchObject({ value: 3, field: "cases", state: "validated" });
      expect(corrected?.newValue).toMatchObject({ value: 4, reason: "Typo" });
      const trans = ev.filter((e) => e.action === "dataset.transition").at(-1);
      expect(trans?.newValue).toMatchObject({ state: "under_review", trigger: "post_validation_correction", reason: "Typo" });
    });

    it("also applies to Published datasets, even when the project configuration forbids the reopen transition", async () => {
      const p = await makeProject(db, countryId, undefined, { levels: 2 });
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      const pm = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: p.id }] })).user;
      await updateWorkflowConfig(db, ctxOf(pm), p.id, { transitions: [{ from: "ingested", to: "provisional", roles: ["country_analyst"], requireReason: false }], exportableStates: ["validated"], blockOnOpenThreads: false });
      const d = await createDataset(db, ctxOf(a), { projectId: p.id, code: "P1" });
      const sid = randomUUID();
      await attachSubmissions(db, null, d.id, [sid]);
      await db.update(datasets).set({ state: "published" }).where(eq(datasets.id, d.id));
      const res = await applyCorrectionRule(db, ctxOf(a), { datasetId: d.id, submissionId: sid, reason: "Fix" });
      expect(res).toMatchObject({ reopened: true });
      // Lookup by submission only (used by edit modules).
      expect(await applyCorrectionRule(db, ctxOf(a), { submissionId: randomUUID(), reason: "n/a" })).toBeNull();
    });

    it("is audited but keeps the state for datasets under review, and needs data:edit and a linked record", async () => {
      const { d, ids } = await newDataset();
      await toState(d.id, "under_review");
      const res = await recordCorrection(db, ctxOf(analyst), d.id, { submissionId: ids[0]!, reason: "r" });
      expect(res.reopened).toBe(false);
      expect((await audit(d.id)).some((e) => e.action === "dataset.record_corrected")).toBe(true);
      await expect(recordCorrection(db, ctxOf(reviewer), d.id, { submissionId: ids[0]!, reason: "r" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(recordCorrection(db, ctxOf(analyst), d.id, { submissionId: randomUUID(), reason: "r" })).rejects.toMatchObject({ code: "validation_failed" });
    });
  });

  describe("exportable states (R-VW-4)", () => {
    it("exports only submissions of validated and published datasets", async () => {
      const p = await makeProject(db, countryId, undefined, { levels: 2 });
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      const rv = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: p.id }] })).user;
      const mk = async (c: string) => {
        const d = await createDataset(db, ctxOf(a), { projectId: p.id, code: c });
        const sid = randomUUID();
        await attachSubmissions(db, ctxOf(a), d.id, [sid]);
        return { d, sid };
      };
      const one = await mk("E1");
      const two = await mk("E2");
      await transitionDataset(db, ctxOf(a), one.d.id, { to: "provisional" });
      await transitionDataset(db, ctxOf(a), two.d.id, { to: "provisional" });
      await transitionDataset(db, ctxOf(a), two.d.id, { to: "under_review" });
      await transitionDataset(db, ctxOf(rv), two.d.id, { to: "validated" });
      expect(await listExportableSubmissionIds(db, p.id)).toEqual([two.sid]);
    });
  });

  describe("comment threads (R-VW-2)", () => {
    it("supports dataset, record and field threads with replies, attribution and resolution", async () => {
      const { d, ids } = await newDataset();
      await toState(d.id, "under_review");
      const t1 = (await createComment(db, ctxOf(reviewer), d.id, { body: "Dataset level", level: "dataset", mentions: [] })) as { id: string };
      const t2 = (await createComment(db, ctxOf(reviewer), d.id, { body: "Record level", level: "record", submissionId: ids[0], mentions: [analyst.id] })) as { id: string };
      const t3 = (await createComment(db, ctxOf(reviewer), d.id, { body: "Field level", level: "field", submissionId: ids[1], fieldName: "age", mentions: [] })) as { id: string };
      await createComment(db, ctxOf(analyst), d.id, { body: "Answer", level: "dataset", parentId: t1.id, mentions: [] });
      await createComment(db, ctxOf(reviewer), d.id, { body: "Thanks", level: "dataset", parentId: t1.id, mentions: [] });

      let threads = await listThreads(db, analyst, d.id);
      expect(threads.map((t) => t.level)).toEqual(["dataset", "record", "field"]);
      const first = threads.find((t) => t.id === t1.id)!;
      expect(first.replies.map((r) => r.body)).toEqual(["Answer", "Thanks"]);
      expect(first.author).toMatchObject({ id: reviewer.id, roles: ["hq_reviewer"] });
      expect(first.replies[0]!.author.id).toBe(analyst.id);
      expect(threads.find((t) => t.id === t3.id)).toMatchObject({ submissionId: ids[1], fieldName: "age", resolved: false });

      // Resolve by the reviewer, then by-state filter, then reopen.
      await setThreadResolved(db, ctxOf(reviewer), t2.id, true);
      threads = await listThreads(db, analyst, d.id, { resolved: false });
      expect(threads.map((t) => t.id)).not.toContain(t2.id);
      const done = (await listThreads(db, analyst, d.id, { resolved: true }))[0]!;
      expect(done.resolvedBy?.id).toBe(reviewer.id);
      await setThreadResolved(db, ctxOf(reviewer), t2.id, false);
      expect((await listThreads(db, analyst, d.id, { resolved: true })).length).toBe(0);

      const actions = (await db.select().from(auditEvents)).filter((e) => e.entityId === t2.id).map((e) => e.action);
      expect(actions).toEqual(expect.arrayContaining(["comment.create", "comment.resolve", "comment.reopen"]));
    });

    it("refuses replies to replies, foreign records, invisible mentions and non-members", async () => {
      const { d, ids } = await newDataset();
      await toState(d.id, "under_review");
      const t = (await createComment(db, ctxOf(reviewer), d.id, { body: "root", level: "dataset", mentions: [] })) as { id: string };
      const reply = (await createComment(db, ctxOf(analyst), d.id, { body: "re", level: "dataset", parentId: t.id, mentions: [] })) as { id: string };
      await expect(createComment(db, ctxOf(analyst), d.id, { body: "x", level: "dataset", parentId: reply.id, mentions: [] })).rejects.toMatchObject({ code: "validation_failed" });
      await expect(createComment(db, ctxOf(analyst), d.id, { body: "x", level: "record", submissionId: randomUUID(), mentions: [] })).rejects.toMatchObject({ code: "validation_failed" });
      await expect(createComment(db, ctxOf(analyst), d.id, { body: "x", level: "dataset", mentions: [outsider.id] })).rejects.toMatchObject({ code: "validation_failed" });
      await expect(createComment(db, ctxOf(outsider), d.id, { body: "x", level: "dataset", mentions: [] })).rejects.toMatchObject({ code: "not_found" });
      expect(ids.length).toBe(2);
    });

    it("lets the author resolve their own thread but not an unrelated reader", async () => {
      const { d } = await newDataset();
      await toState(d.id, "validated");
      const t = (await createComment(db, ctxOf(manager), d.id, { body: "note", level: "dataset", mentions: [] })) as { id: string };
      await expect(setThreadResolved(db, ctxOf(outsider), t.id, true)).rejects.toMatchObject({ code: "not_found" });
      expect((await setThreadResolved(db, ctxOf(manager), t.id, true)).resolved).toBe(true);
    });

    it("keeps comments immutable at the database level", async () => {
      const { d } = await newDataset();
      const t = (await createComment(db, ctxOf(analyst), d.id, { body: "keep me", level: "dataset", mentions: [] })) as { id: string };
      await expect(db.update(comments).set({ body: "edited" }).where(eq(comments.id, t.id))).rejects.toThrow();
      await expect(db.delete(comments).where(eq(comments.id, t.id))).rejects.toThrow();
      await expect(db.execute(sql`UPDATE comments SET author_id = NULL WHERE id = ${t.id}`)).rejects.toThrow();
    });
  });

  describe("notifications (R-VW-6)", () => {
    const outboxFor = async (datasetId: string) => db.select().from(notificationOutbox).where(eq(notificationOutbox.datasetId, datasetId));

    it("queues the four events for the right recipients, never the actor, no comment text", async () => {
      const { d } = await newDataset();
      await move(analyst, d.id, "provisional");
      await move(analyst, d.id, "under_review");
      let box = await outboxFor(d.id);
      expect(box.filter((b) => b.event === "dataset_awaiting_review").map((b) => b.userId)).toEqual([reviewer.id]);

      await createComment(db, ctxOf(reviewer), d.id, { body: "secret detail xyz", level: "dataset", mentions: [] });
      box = await outboxFor(d.id);
      const comment = box.filter((b) => b.event === "comment_added").map((b) => b.userId);
      expect(comment).toContain(analyst.id);
      expect(comment).not.toContain(reviewer.id);
      expect(comment).not.toContain(manager.id); // cannot see an under-review dataset
      expect(JSON.stringify(box.map((b) => b.payload))).not.toContain("secret detail xyz");

      await move(reviewer, d.id, "validated");
      box = await outboxFor(d.id);
      expect(box.filter((b) => b.event === "dataset_validated").map((b) => b.userId).sort()).toEqual([analyst.id, manager.id].sort());

      const { d: d2 } = await newDataset();
      await toState(d2.id, "under_review");
      await move(reviewer, d2.id, "rejected", "bad");
      expect((await outboxFor(d2.id)).some((b) => b.event === "dataset_rejected" && b.userId === analyst.id)).toBe(true);
    });

    it("respects per-user preferences and audits their change", async () => {
      const prefs = await getNotificationPreferences(db, reviewer.id);
      expect(prefs.every((p) => p.enabled)).toBe(true);
      await setNotificationPreferences(db, ctxOf(reviewer), [{ event: "dataset_awaiting_review", channel: "email", enabled: false }]);
      expect((await getNotificationPreferences(db, reviewer.id)).find((p) => p.event === "dataset_awaiting_review")?.enabled).toBe(false);
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      expect((await outboxFor(d.id)).filter((b) => b.event === "dataset_awaiting_review")).toEqual([]);
      const ev = (await db.select().from(auditEvents)).filter((e) => e.action === "notification_preferences.update" && e.actorId === reviewer.id);
      expect(ev.length).toBeGreaterThan(0);
      await setNotificationPreferences(db, ctxOf(reviewer), [{ event: "dataset_awaiting_review", channel: "email", enabled: true }]);
      reviewer = await reload(db, reviewer);
    });

    it("dispatches through the gateway's e-mail adapter, retries failures with backoff and never loses a message", async () => {
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      const mine = (await outboxFor(d.id)).map((b) => b.id);
      const sent: OutboundMessage[] = [];
      let fail = true;
      const email: ChannelAdapter = {
        channel: "email",
        providers: ["smtp"],
        async send(m) {
          if (!m.outboxIds.some((id) => mine.includes(id))) return {}; // rows of other tests are handled too, ignore content
          if (fail) throw new Error("smtp down");
          sent.push(m);
          return {};
        },
      };
      const first = await runNotificationDispatch(db, [email], { batchSize: 500 });
      expect(first.retrying).toBeGreaterThan(0);
      let rows = await outboxFor(d.id);
      expect(rows.every((r) => r.status === "pending" && r.attempts === 1 && r.lastError === "smtp down")).toBe(true);
      expect(rows[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      fail = false;
      const later = new Date(Date.now() + 10 * 60_000);
      const second = await runNotificationDispatch(db, [email], { batchSize: 500, now: later });
      expect(second.sent).toBeGreaterThan(0);
      rows = await outboxFor(d.id);
      expect(rows.every((r) => r.status === "sent" && r.source === "workflow" && r.leaseUntil === null)).toBe(true);
      expect(sent[0]).toMatchObject({ event: "dataset_awaiting_review", channel: "email", recipient: { email: expect.any(String) }, payload: { datasetCode: d.code }, ackLink: null });
    });

    it("leaves e-mail rows queued while no e-mail channel is configured", async () => {
      const { d } = await newDataset();
      await toState(d.id, "under_review");
      await runNotificationDispatch(db, [], { batchSize: 500 });
      expect((await outboxFor(d.id)).every((r) => r.status === "pending" && r.attempts === 0)).toBe(true);
    });
  });

  describe("three-level circuit (ADR-0025)", () => {
    let p3: Awaited<ReturnType<typeof makeProject>>;
    let submitter: SessionUser;
    let second: SessionUser;
    let hq: SessionUser;
    let regional: SessionUser;
    let pm3: SessionUser;

    beforeAll(async () => {
      p3 = await makeProject(db, countryId);
      submitter = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p3.id }] })).user;
      second = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p3.id }] })).user;
      hq = (await makeUser(db, countryId, { roles: [{ role: "hq_reviewer", projectId: p3.id }] })).user;
      regional = (await makeUser(db, countryId, { roles: [{ role: "regional_reviewer", projectId: p3.id }] })).user;
      pm3 = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: p3.id }] })).user;
    });

    async function submitted(codeSuffix: string) {
      const d = await createDataset(db, ctxOf(submitter), { projectId: p3.id, code: `T3-${codeSuffix}-${randomUUID().slice(0, 6)}` });
      await attachSubmissions(db, ctxOf(submitter), d.id, [randomUUID()]);
      await transitionDataset(db, ctxOf(submitter), d.id, { to: "provisional" });
      await transitionDataset(db, ctxOf(submitter), d.id, { to: "under_review" });
      return d;
    }
    const outboxFor = (datasetId: string) => db.select().from(notificationOutbox).where(eq(notificationOutbox.datasetId, datasetId));

    it("gives a new project the three-level defaults, with the regional state neither exportable nor frozen", async () => {
      const cfg = await getWorkflowConfig(db, ctxOf(pm3), p3.id);
      expect(cfg).toMatchObject({ isDefault: true, levels: 3, fourEyes: true, regional: { mode: "in_platform" }, reports: { requireValidated: true } });
      expect(cfg.transitions.some((t) => t.from === "under_review" && t.to === "regional_review")).toBe(true);
      expect(cfg.transitions.some((t) => t.from === "under_review" && t.to === "validated")).toBe(false);
      expect(cfg.exportableStates).toEqual(["validated", "published"]);
    });

    it("runs mission, region and headquarters in turn, the submitter kept out by the four-eyes rule", async () => {
      const d = await submitted("A");
      // Both analysts hold the role, but the one who submitted the batch cannot pass it on.
      await expect(transitionDataset(db, ctxOf(submitter), d.id, { to: "regional_review" })).rejects.toMatchObject({ code: "forbidden", details: { reason: "four_eyes" } });
      const seen = await getDataset(db, ctxOf(submitter), d.id);
      expect(seen.allowedTransitions).toEqual([]);
      expect(seen.blockers).toEqual([{ code: "four_eyes", count: 1 }]);
      expect(seen.workflow).toEqual({ levels: 3, fourEyes: true, regionalMode: "in_platform" });
      expect((await getDataset(db, ctxOf(second), d.id)).allowedTransitions.map((t) => t.to).sort()).toEqual(["regional_review", "rejected"]);
      // The mission team was told a batch awaits its review (second member and HQ), never the submitter.
      const awaiting = (await outboxFor(d.id)).filter((r) => r.event === "dataset_awaiting_review");
      expect(awaiting.map((r) => r.userId).sort()).toEqual([hq.id, second.id].sort());

      const forwarded = await transitionDataset(db, ctxOf(second), d.id, { to: "regional_review" });
      expect(forwarded).toMatchObject({ state: "regional_review", provisional: true, exportable: false, frozenAt: null });
      expect((await outboxFor(d.id)).filter((r) => r.event === "dataset_awaiting_regional_review").map((r) => r.userId)).toEqual([regional.id]);
      expect((await datasetSummary(db, regional, p3.id)).states.some((s) => s.state === "regional_review")).toBe(true);

      // Only the regional reviewer validates at this level; HQ then publishes.
      await expect(transitionDataset(db, ctxOf(hq), d.id, { to: "validated" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(transitionDataset(db, ctxOf(regional), d.id, { to: "rejected" })).rejects.toMatchObject({ code: "validation_failed" });
      const validated = await transitionDataset(db, ctxOf(regional), d.id, { to: "validated" });
      expect(validated.state).toBe("validated");
      expect(validated.frozenAt).not.toBeNull();
      expect((await outboxFor(d.id)).filter((r) => r.event === "dataset_validated").map((r) => r.userId).sort()).toEqual([hq.id, pm3.id, second.id, submitter.id].sort());
      expect((await transitionDataset(db, ctxOf(pm3), d.id, { to: "published" })).state).toBe("published");
      const history = await datasetHistory(db, submitter, d.id);
      expect(history.filter((h) => h.action === "dataset.transition").map((h) => h.to)).toEqual(["published", "validated", "regional_review", "under_review", "provisional"]);
    });

    it("lets a project switch the four-eyes rule off", async () => {
      const p = await makeProject(db, countryId);
      const a = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: p.id }] })).user;
      const m = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: p.id }] })).user;
      await updateWorkflowConfig(db, ctxOf(m), p.id, { exportableStates: ["validated", "published"], fourEyes: false });
      expect((await getWorkflowConfig(db, ctxOf(m), p.id)).fourEyes).toBe(false);
      const d = await createDataset(db, ctxOf(a), { projectId: p.id, code: "FE-1" });
      await transitionDataset(db, ctxOf(a), d.id, { to: "provisional" });
      await transitionDataset(db, ctxOf(a), d.id, { to: "under_review" });
      expect((await transitionDataset(db, ctxOf(a), d.id, { to: "regional_review" })).state).toBe("regional_review");
    });

    it("records the decision of an external regional tool, with hand-over file, audit and history", async () => {
      const d = await submitted("B");
      await transitionDataset(db, ctxOf(second), d.id, { to: "regional_review" });
      // In-platform mode: no hand-over, no external decision.
      await expect(exportDatasetForRegionalReview(db, ctxOf(hq), d.id)).rejects.toMatchObject({ code: "forbidden", details: { reason: "regional_mode" } });
      await expect(recordRegionalDecision(db, ctxOf(hq), d.id, { decision: "validated", externalReference: "DV-1" })).rejects.toMatchObject({ code: "forbidden", details: { reason: "regional_mode" } });
      expect((await getDataset(db, ctxOf(hq), d.id)).regionalDecisionAllowed).toBe(false);

      await updateWorkflowConfig(db, ctxOf(pm3), p3.id, { levels: 3, exportableStates: ["validated", "published"], regional: { mode: "external" } });
      const detail = await getDataset(db, ctxOf(hq), d.id);
      expect(detail.workflow.regionalMode).toBe("external");
      expect(detail.regionalDecisionAllowed).toBe(true);
      expect((await getDataset(db, ctxOf(second), d.id)).regionalDecisionAllowed).toBe(false);

      const file = await exportDatasetForRegionalReview(db, ctxOf(hq), d.id);
      expect(file.records).toHaveLength(1);
      expect(file.truncated).toBe(false);
      await expect(exportDatasetForRegionalReview(db, ctxOf(second), d.id)).rejects.toMatchObject({ code: "forbidden" });

      await expect(recordRegionalDecision(db, ctxOf(second), d.id, { decision: "validated", externalReference: "DV-2" })).rejects.toMatchObject({ code: "forbidden" });
      await expect(recordRegionalDecision(db, ctxOf(hq), d.id, { decision: "rejected", externalReference: "DV-2" })).rejects.toMatchObject({ code: "validation_failed" });
      await expect(recordRegionalDecision(db, ctxOf(hq), d.id, { decision: "validated", externalReference: "DV-2", expectedVersion: 1 })).rejects.toMatchObject({ code: "conflict" });
      const decided = await recordRegionalDecision(db, ctxOf(hq), d.id, { decision: "validated", externalReference: "DV-2", decidedAt: "2026-10-15" });
      expect(decided.state).toBe("validated");
      expect(decided.frozenAt).not.toBeNull();
      await expect(recordRegionalDecision(db, ctxOf(hq), d.id, { decision: "validated", externalReference: "DV-3" })).rejects.toMatchObject({ code: "invalid_transition" });

      const ev = await audit(d.id);
      expect(ev.some((e) => e.action === "dataset.regional_export")).toBe(true);
      const decision = ev.find((e) => e.action === "dataset.regional_decision");
      expect(decision?.newValue).toMatchObject({ decision: "validated", externalReference: "DV-2", mode: "external" });
      const transition = ev.filter((e) => e.action === "dataset.transition").at(-1);
      expect(transition?.newValue).toMatchObject({ state: "validated", trigger: "regional_decision", externalReference: "DV-2" });
      expect((await datasetHistory(db, hq, d.id)).some((h) => h.action === "dataset.regional_decision")).toBe(true);

      await updateWorkflowConfig(db, ctxOf(pm3), p3.id, { levels: 3, exportableStates: ["validated", "published"], regional: { mode: "in_platform" } });
    });

    it("refuses reports and drafts on data that is not validated unless the project allows it", async () => {
      await expect(assertAnalysisAllowed(db, p3.id, ["validated", "provisional"])).rejects.toMatchObject({ code: "conflict", details: { reason: "validation_required", states: ["provisional"] } });
      await expect(assertAnalysisAllowed(db, p3.id, ["validated", "regional_review"])).rejects.toMatchObject({ details: { states: ["regional_review"] } });
      await expect(assertAnalysisAllowed(db, p3.id, ["validated", "published"])).resolves.toBeUndefined();
      await updateWorkflowConfig(db, ctxOf(pm3), p3.id, { levels: 3, exportableStates: ["validated", "published"], reports: { requireValidated: false } });
      await expect(assertAnalysisAllowed(db, p3.id, ["provisional"])).resolves.toBeUndefined();
      await updateWorkflowConfig(db, ctxOf(pm3), p3.id, { levels: 3, exportableStates: ["validated", "published"] });
    });

    it("keeps the two-level circuit untouched for a project configured with it", async () => {
      const cfg = await getWorkflowConfig(db, ctxOf(manager), project.id);
      expect(cfg).toMatchObject({ isDefault: false, levels: 2 });
      expect(cfg.transitions.some((t) => t.to === "regional_review")).toBe(false);
    });
  });
});
