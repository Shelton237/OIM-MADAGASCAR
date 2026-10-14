import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runNotificationDispatch, type ChannelAdapter, type Db, type OutboundMessage, type RequestContext, type SendResult, type SessionUser } from "@mdp/db";
import { createThresholdSchema, updateThresholdSchema } from "@mdp/shared";
import { acknowledgeAlert, getAlert, listAlerts } from "../src/alerts";
import { refreshProject } from "../src/compute";
import { evaluateProject, evaluateThreshold } from "../src/evaluate";
import { createThreshold, deleteThreshold, listThresholds, updateThreshold } from "../src/thresholds";
import { addObservations, closeDb, describeDb, makeIndicator, makeUser, makeWorld, openDb, SRC, type ObsInput, type World } from "./helpers";

describeDb("thresholds and alerts (BE-24)", () => {
  let db: Db;
  let w: World;
  let manager: SessionUser;
  let analyst: SessionUser;
  let reviewer: SessionUser;
  let outsider: SessionUser;
  let indicatorId: string;
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.5", requestId: "test-req" });
  const NOW = new Date("2026-03-20T10:00:00Z");
  const opts = { src: SRC, now: NOW, today: "2026-03-20", appBaseUrl: "https://mdp.example.test" };

  const makeObs = (day: string, district: string, n: number, site?: string): ObsInput[] => Array.from({ length: n }, () => ({ day, district, site, state: "provisional" }));

  beforeAll(async () => {
    db = openDb();
    w = await makeWorld(db);
    const other = await makeWorld(db);
    manager = await makeUser(db, w.countryId, [{ role: "project_manager", projectId: w.projectId }]);
    analyst = await makeUser(db, w.countryId, [{ role: "country_analyst", projectId: w.projectId }]);
    reviewer = await makeUser(db, w.countryId, [{ role: "hq_reviewer", projectId: w.projectId }]);
    outsider = await makeUser(db, w.countryId, [{ role: "country_analyst", projectId: other.projectId }]);
    indicatorId = await makeIndicator(db, w, "suspected_cases", { kind: "count" }, { unit: { fr: "cas" } });
    await addObservations(db, w, [
      // District A1: 4 cases in the previous 3 days, 8 in the last 3 days (+100 %). Site 1 has 6 cases today.
      ...makeObs("2026-03-16", w.districts.a1, 4, w.sites.s2),
      ...makeObs("2026-03-18", w.districts.a1, 2, w.sites.s2),
      ...makeObs("2026-03-19", w.districts.a1, 0),
      ...makeObs("2026-03-20", w.districts.a1, 6, w.sites.s1),
      // District B1: 5 then 6 (+20 %).
      ...makeObs("2026-03-15", w.districts.b1, 5, w.sites.s3),
      ...makeObs("2026-03-19", w.districts.b1, 6, w.sites.s3),
    ]);
    await refreshProject(db, w.projectId, { src: SRC });
  });
  afterAll(async () => {
    await closeDb(db);
  });

  const relative = () =>
    createThresholdSchema.parse({
      projectId: w.projectId,
      name: "Rise in suspected cases",
      indicatorId,
      rule: { type: "relative", percent: 50, days: 3, minCurrent: 3 },
      targetLevel: "district",
      severity: "critical",
      minRepeatMinutes: 60 * 24,
      recipients: [{ channel: "email", address: "alerts@example.test" }, { channel: "email", address: "second@example.test" }],
    });

  let thresholdId = "";
  let alertId = "";

  it("creates thresholds for project managers only, with audit (R-AL-1, R-AL-6)", async () => {
    await expect(createThreshold(db, ctx(analyst), relative())).rejects.toMatchObject({ code: "forbidden" });
    await expect(createThreshold(db, ctx(outsider), relative())).rejects.toMatchObject({ code: "not_found" });
    const t = await createThreshold(db, ctx(manager), relative());
    thresholdId = t.id;
    expect(t.rule).toMatchObject({ type: "relative", percent: 50, days: 3 });
    const [ev] = (await db.execute(sql`SELECT action, actor_id, previous_value, new_value, request_id FROM audit_events WHERE entity_type = 'threshold' AND entity_id = ${t.id}`)).rows as Record<string, unknown>[];
    expect(ev).toMatchObject({ action: "threshold.create", actor_id: manager.id, previous_value: null, request_id: "test-req" });
  });

  it("writes old and new values when a threshold changes, and when it is deleted", async () => {
    const upd = updateThresholdSchema.parse({ rule: { type: "relative", percent: 80, days: 3, minCurrent: 3 } });
    const t = await updateThreshold(db, ctx(manager), thresholdId, upd);
    expect(t.rule).toMatchObject({ percent: 80 });
    const evs = (await db.execute(sql`SELECT action, previous_value, new_value FROM audit_events WHERE entity_id = ${thresholdId} ORDER BY id`)).rows as { action: string; previous_value: { rule: { percent: number } }; new_value: { rule: { percent: number } } }[];
    expect(evs.map((e) => e.action)).toEqual(["threshold.create", "threshold.update"]);
    expect(evs[1]?.previous_value.rule.percent).toBe(50);
    expect(evs[1]?.new_value.rule.percent).toBe(80);
    // restore the original rule
    await updateThreshold(db, ctx(manager), thresholdId, updateThresholdSchema.parse({ rule: { type: "relative", percent: 50, days: 3, minCurrent: 3 } }));
    const tmp = await createThreshold(db, ctx(manager), { ...relative(), name: "temp" });
    await deleteThreshold(db, ctx(manager), tmp.id);
    const del = (await db.execute(sql`SELECT action, previous_value FROM audit_events WHERE entity_id = ${tmp.id} ORDER BY id DESC LIMIT 1`)).rows[0] as { action: string; previous_value: { name: string } };
    expect(del).toMatchObject({ action: "threshold.delete" });
    expect(del.previous_value.name).toBe("temp");
  });

  it("rejects thresholds on breakdown indicators and malformed recipients", async () => {
    const bd = await makeIndicator(db, w, "modes", { kind: "breakdown", field: "mode" });
    await expect(createThreshold(db, ctx(manager), { ...relative(), indicatorId: bd })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(createThreshold(db, ctx(manager), { ...relative(), recipients: [{ channel: "email", address: "not-an-email" }] })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("raises one alert for the district that rose more than X percent over N days (R-AL-2, R-AL-3)", async () => {
    const r = await evaluateThreshold(db, thresholdId, opts);
    expect(r).toMatchObject({ raised: 1, notificationsQueued: 2 });
    const list = await listAlerts(db, manager, { projectId: w.projectId, status: "active", limit: 50, offset: 0 });
    expect(list.items).toHaveLength(1);
    const a = list.items[0]!;
    alertId = a.id;
    expect(a).toMatchObject({ status: "open", severity: "critical", targetName: "District A1", value: 8, baseline: 4, changePct: 100, unitLevel: "district", ruleType: "relative" });
    expect(list.counts).toEqual({ open: 1, acknowledged: 0, critical: 1 });
    // One outbox for every producer (ADR-0021): external e-mail recipients, source "alert", critical priority.
    const notes = (await db.execute(sql`SELECT recipient_contact ->> 'address' AS address, event, source, priority, channel, status, payload FROM notification_outbox WHERE alert_id = ${alertId} ORDER BY id`))
      .rows as { address: string; event: string; source: string; priority: string; channel: string; status: string; payload: { link: string; targetName: string } }[];
    expect(notes.map((n) => n.address)).toEqual(["alerts@example.test", "second@example.test"]);
    expect(notes[0]).toMatchObject({ event: "alert_raised", source: "alert", priority: "critical", channel: "email", status: "pending" });
    expect(notes[0]?.payload.link).toBe(`https://mdp.example.test/?alert=${alertId}`);
  });

  it("does not duplicate the alert or its notification on re-evaluation, inside the minimum interval (R-AL-8)", async () => {
    const again = await evaluateThreshold(db, thresholdId, { ...opts, now: new Date(NOW.getTime() + 30 * 60_000) });
    expect(again).toMatchObject({ raised: 0, repeated: 0, notificationsQueued: 0 });
    const n = (await db.execute(sql`SELECT count(*)::int AS n FROM notification_outbox WHERE alert_id = ${alertId}`)).rows[0] as { n: number };
    expect(n.n).toBe(2);
  });

  it("evaluates absolute thresholds per site", async () => {
    const t = await createThreshold(
      db,
      ctx(manager),
      createThresholdSchema.parse({ projectId: w.projectId, name: "Site volume", indicatorId, rule: { type: "absolute", value: 5, windowDays: 1 }, targetLevel: "site", recipients: [] }),
    );
    const r = await evaluateThreshold(db, t.id, opts);
    expect(r.raised).toBe(1);
    const list = await listAlerts(db, manager, { projectId: w.projectId, status: "active", thresholdId: t.id, limit: 50, offset: 0 });
    expect(list.items[0]).toMatchObject({ targetName: "Site 1", siteId: w.sites.s1, value: 6, unitLevel: "site", ruleType: "absolute" });
    expect(r.notificationsQueued).toBe(0);
    await updateThreshold(db, ctx(manager), t.id, { enabled: false });
    const off = await evaluateThreshold(db, t.id, opts);
    expect(off.resolved).toBe(1);
  });

  it("applies per-target overrides (R-AL-3)", async () => {
    const t = await createThreshold(db, ctx(manager), { ...relative(), name: "override", overrides: [{ targetId: w.districts.a1, percent: 500 }], recipients: [] });
    const r = await evaluateThreshold(db, t.id, opts);
    expect(r.raised).toBe(0);
    await deleteThreshold(db, ctx(manager), t.id);
  });

  it("repeats the notification once the interval has elapsed while nobody took charge", async () => {
    const r = await evaluateThreshold(db, thresholdId, { ...opts, now: new Date(NOW.getTime() + 25 * 3600_000) });
    expect(r.repeated).toBe(1);
    expect(r.notificationsQueued).toBe(2);
    const detail = await getAlert(db, manager, alertId);
    expect(detail.events.map((e) => e.type)).toEqual(["raised", "notified", "repeated", "notified"]);
  });

  it("acknowledges with actor and timestamp, audited; acknowledged alerts no longer repeat (R-AL-5)", async () => {
    await expect(acknowledgeAlert(db, ctx(outsider), alertId)).rejects.toMatchObject({ code: "not_found" });
    const a = await acknowledgeAlert(db, ctx(analyst), alertId, "Team dispatched");
    expect(a).toMatchObject({ status: "acknowledged", acknowledgeNote: "Team dispatched" });
    expect(a.acknowledgedBy?.id).toBe(analyst.id);
    expect(a.acknowledgedAt).not.toBeNull();
    await expect(acknowledgeAlert(db, ctx(manager), alertId)).rejects.toMatchObject({ code: "conflict" });
    const [audit] = (await db.execute(sql`SELECT action, actor_id FROM audit_events WHERE entity_id = ${alertId}`)).rows as { action: string; actor_id: string }[];
    expect(audit).toMatchObject({ action: "alert.acknowledge", actor_id: analyst.id });
    const later = await evaluateThreshold(db, thresholdId, { ...opts, now: new Date(NOW.getTime() + 72 * 3600_000) });
    expect(later.repeated).toBe(0);
    const detail = await getAlert(db, reviewer, alertId);
    expect(detail.events.at(-1)).toMatchObject({ type: "acknowledged", actor: { id: analyst.id } });
    const counts = await listAlerts(db, reviewer, { projectId: w.projectId, status: "all", limit: 50, offset: 0 });
    expect(counts.counts.acknowledged).toBeGreaterThanOrEqual(1);
  });

  it("resolves the alert when the condition clears and keeps it in the history", async () => {
    await db.execute(sql`UPDATE analytics_feed_observations SET state = 'rejected', updated_at = now() WHERE project_id = ${w.projectId}::uuid AND district_id = ${w.districts.a1}::uuid AND observed_on >= '2026-03-18'`);
    await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    const r = await evaluateThreshold(db, thresholdId, { ...opts, now: new Date(NOW.getTime() + 73 * 3600_000) });
    expect(r.resolved).toBe(1);
    const active = await listAlerts(db, manager, { projectId: w.projectId, status: "active", thresholdId, limit: 50, offset: 0 });
    expect(active.items).toHaveLength(0);
    const history = await listAlerts(db, manager, { projectId: w.projectId, status: "resolved", thresholdId, limit: 50, offset: 0 });
    expect(history.items).toHaveLength(1);
    expect(history.items[0]?.resolvedAt).not.toBeNull();
    const detail = await getAlert(db, manager, alertId);
    expect(detail.events.map((e) => e.type)).toEqual(["raised", "notified", "repeated", "notified", "acknowledged", "resolved"]);
  });

  it("does not re-notify a condition that flaps inside the minimum interval", async () => {
    await db.execute(sql`UPDATE analytics_feed_observations SET state = 'provisional', updated_at = now() WHERE project_id = ${w.projectId}::uuid AND district_id = ${w.districts.a1}::uuid AND observed_on >= '2026-03-18'`);
    await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    // The last notification of this condition was at NOW + 25 h; 2 hours later the interval (24 h) has not elapsed.
    const r = await evaluateThreshold(db, thresholdId, { ...opts, now: new Date(NOW.getTime() + 27 * 3600_000) });
    expect(r).toMatchObject({ raised: 1, suppressed: 1, notificationsQueued: 0 });
  });

  it("flapping inside the interval raises an alert but suppresses the notification", async () => {
    const t = await createThreshold(db, ctx(manager), { ...relative(), name: "flap", minRepeatMinutes: 600 });
    const first = await evaluateThreshold(db, t.id, opts);
    expect(first.notificationsQueued).toBe(2);
    await db.execute(sql`UPDATE analytics_feed_observations SET state = 'rejected', updated_at = now() WHERE project_id = ${w.projectId}::uuid AND district_id = ${w.districts.a1}::uuid AND observed_on >= '2026-03-18'`);
    await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    const cleared = await evaluateThreshold(db, t.id, { ...opts, now: new Date(NOW.getTime() + 60_000) });
    expect(cleared.resolved).toBe(1);
    await db.execute(sql`UPDATE analytics_feed_observations SET state = 'provisional', updated_at = now() WHERE project_id = ${w.projectId}::uuid AND district_id = ${w.districts.a1}::uuid AND observed_on >= '2026-03-18' AND state = 'rejected'`);
    await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    const again = await evaluateThreshold(db, t.id, { ...opts, now: new Date(NOW.getTime() + 120_000) });
    expect(again).toMatchObject({ raised: 1, suppressed: 1, notificationsQueued: 0 });
    const list = await listAlerts(db, manager, { projectId: w.projectId, status: "active", thresholdId: t.id, limit: 5, offset: 0 });
    const detail = await getAlert(db, manager, list.items[0]!.id);
    expect(detail.events.map((e) => e.type)).toEqual(["raised", "notification_suppressed"]);
  });

  it("evaluates a whole project", async () => {
    const r = await evaluateProject(db, w.projectId, opts);
    expect(r.thresholds).toBeGreaterThanOrEqual(2);
  });

  it("lists thresholds to readers only and hides other projects", async () => {
    expect((await listThresholds(db, reviewer, w.projectId)).length).toBeGreaterThanOrEqual(2);
    await expect(listThresholds(db, outsider, w.projectId)).rejects.toMatchObject({ code: "not_found" });
    await expect(listAlerts(db, outsider, { projectId: w.projectId, status: "all", limit: 5, offset: 0 })).rejects.toMatchObject({ code: "not_found" });
    await expect(updateThreshold(db, ctx(reviewer), thresholdId, { enabled: false })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps the alert history append-only", async () => {
    await expect(db.execute(sql`UPDATE alert_events SET type = 'x' WHERE alert_id = ${alertId}::uuid`)).rejects.toThrow();
  });

  it("delivers alert messages through the single gateway dispatcher, e-mail unchanged (R-AL-7, ADR-0021)", async () => {
    const sent: OutboundMessage[] = [];
    const email: ChannelAdapter = {
      channel: "email",
      providers: ["smtp"],
      send: async (m): Promise<SendResult> => {
        sent.push(m);
        return {};
      },
    };
    const res = await runNotificationDispatch(db, [email], { batchSize: 500, now: new Date(Date.now() + 60_000), baseUrl: "https://mdp.example.test" });
    expect(res.sent).toBeGreaterThanOrEqual(4);
    const mine = sent.filter((m) => m.source === "alert" && (m.payload as { thresholdName?: string }).thresholdName === "Rise in suspected cases");
    expect(mine.map((m) => m.recipient.email).sort()).toEqual(expect.arrayContaining(["alerts@example.test", "second@example.test"]));
    expect(mine[0]?.payload).not.toHaveProperty("data");
    // External addresses get no acknowledgement link (it is bound to a user account).
    expect(mine.every((m) => m.ackLink === null)).toBe(true);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM notification_outbox WHERE alert_id = ${alertId} AND status = 'pending'`)).rows[0]).toEqual({ n: 0 });
    // The former outbox is history only.
    await expect(
      db.execute(sql`INSERT INTO alert_notifications (alert_id, project_id, channel, address, kind, payload) VALUES (${alertId}::uuid, ${w.projectId}::uuid, 'email', 'x@example.test', 'raised', '{}'::jsonb)`),
    ).rejects.toThrow();
  });

  it("notifies user and role recipients and checks that users belong to the project", async () => {
    await expect(createThreshold(db, ctx(manager), { ...relative(), name: "outsider", recipients: [{ kind: "user", userId: outsider.id }] })).rejects.toMatchObject({ code: "validation_failed" });
    const t = await createThreshold(db, ctx(manager), { ...relative(), name: "people", minRepeatMinutes: 0, recipients: [{ kind: "user", userId: analyst.id }, { kind: "role", role: "project_manager" }] });
    const r = await evaluateThreshold(db, t.id, { ...opts, now: new Date(NOW.getTime() + 200 * 3600_000) });
    expect(r.raised + r.repeated).toBeGreaterThanOrEqual(1);
    const rows = (await db.execute(sql`SELECT o.user_id, o.channel FROM notification_outbox o JOIN alerts a ON a.id = o.alert_id WHERE a.threshold_id = ${t.id}::uuid`)).rows as { user_id: string; channel: string }[];
    expect([...new Set(rows.map((x) => x.user_id))].sort()).toEqual([analyst.id, manager.id].sort());
    expect(rows.every((x) => x.channel === "email")).toBe(true);
  });
});
