import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { newSessionToken, type Db, type SessionUser } from "@mdp/db";
import { evaluateProject } from "../src/evaluate";
import { refreshProject } from "../src/compute";
import { todayInZone } from "../src/periods";
import { closeDb, countryId, describeDb, makeIndicator, makeProject, makeUser, openDb, type World } from "./helpers";
// Route handlers of the web app, exercised through real Request objects and real sessions.
import * as indicatorsRoute from "../../../web/app/api/(analytics)/analytics/indicators/route";
import * as queryRoute from "../../../web/app/api/(analytics)/analytics/query/route";
import * as recordsRoute from "../../../web/app/api/(analytics)/analytics/records/route";
import * as exportRoute from "../../../web/app/api/(analytics)/analytics/export/route";
import * as layersRoute from "../../../web/app/api/(analytics)/analytics/map/layers/route";
import * as choroplethRoute from "../../../web/app/api/(analytics)/analytics/map/choropleth/route";
import * as symbolsRoute from "../../../web/app/api/(analytics)/analytics/map/symbols/route";
import * as timelineRoute from "../../../web/app/api/(analytics)/analytics/map/timeline/route";
import * as flowsRoute from "../../../web/app/api/(analytics)/analytics/map/flows/route";
import * as unitRoute from "../../../web/app/api/(analytics)/analytics/unit/[code]/route";
import * as siteRoute from "../../../web/app/api/(analytics)/analytics/site/[id]/route";
import * as thresholdsRoute from "../../../web/app/api/(analytics)/analytics/thresholds/route";
import * as thresholdRoute from "../../../web/app/api/(analytics)/analytics/thresholds/[id]/route";
import * as alertsRoute from "../../../web/app/api/(analytics)/analytics/alerts/route";
import * as alertRoute from "../../../web/app/api/(analytics)/analytics/alerts/[id]/route";
import * as ackRoute from "../../../web/app/api/(analytics)/analytics/alerts/[id]/acknowledge/route";
import * as dashboardsRoute from "../../../web/app/api/(analytics)/analytics/dashboards/route";
import * as dashboardRoute from "../../../web/app/api/(analytics)/analytics/dashboards/[id]/route";
import * as resetRoute from "../../../web/app/api/(analytics)/analytics/dashboards/[id]/reset/route";
import * as widgetsQueryRoute from "../../../web/app/api/(analytics)/analytics/widgets/query/route";
import * as contextRoute from "../../../web/app/api/(analytics)/analytics/context/route";
import * as formUsageRoute from "../../../web/app/api/(analytics)/analytics/form-usage/route";

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON response bodies are asserted structurally */
type Json = any;

describeDb("analytics HTTP routes (session, can(), audit, contract shapes)", () => {
  let db: Db;
  let projectId: string;
  let manager: SessionUser;
  let analyst: SessionUser;
  let outsider: SessionUser;
  const tokens = new Map<string, string>();
  const ORIGIN = "http://localhost:3000";
  const u = { region: randomUUID(), district: randomUUID(), commune: randomUUID() };
  const siteId = randomUUID();
  const formId = randomUUID();

  async function login(user: SessionUser): Promise<string> {
    const { token, tokenHash } = newSessionToken();
    await db.execute(sql`INSERT INTO sessions (user_id, token_hash, expires_at, absolute_expires_at) VALUES (${user.id}::uuid, ${tokenHash}, now() + interval '1 hour', now() + interval '8 hours')`);
    tokens.set(user.id, token);
    return token;
  }

  async function call(
    mod: Record<string, unknown>,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    opts: { as?: SessionUser | null; body?: unknown; params?: Record<string, string>; origin?: string } = {},
  ): Promise<{ status: number; body: Json; res: Response }> {
    const headers: Record<string, string> = {};
    if (opts.as) headers.cookie = `mdp_session=${tokens.get(opts.as.id)}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers.origin = opts.origin ?? ORIGIN;
    const req = new Request(`${ORIGIN}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    const handler = mod[method] as (r: Request, c?: { params: Promise<Record<string, string>> }) => Promise<Response>;
    const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
    const text = await res.clone().text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body, res };
  }

  const qs = (extra: Record<string, string> = {}) => "?" + new URLSearchParams({ projectId, ...extra }).toString();

  beforeAll(async () => {
    db = openDb();
    const cid = await countryId(db);
    projectId = await makeProject(db, cid);
    manager = await makeUser(db, cid, [{ role: "project_manager", projectId }]);
    analyst = await makeUser(db, cid, [{ role: "country_analyst", projectId }]);
    outsider = await makeUser(db, cid, [{ role: "country_analyst", projectId: await makeProject(db, cid) }]);
    for (const x of [manager, analyst, outsider]) await login(x);

    const unit = (id: string, level: string, parent: string | null, name: string, code: string) =>
      db.execute(sql`INSERT INTO admin_units (id, country_id, level, parent_id, name, name_key, national_code) VALUES (${id}::uuid, ${cid}::uuid, ${level}, ${parent}::uuid, ${name}, ${name.toLowerCase() + projectId}, ${code + projectId.slice(0, 4)})`);
    await unit(u.region, "region", null, "Boeny", "R");
    await unit(u.district, "district", u.region, "Mahajanga I", "D");
    await unit(u.commune, "commune", u.district, "Mahajanga Ville", "C");
    await db.execute(sql`INSERT INTO sites (id, country_id, code, name, name_key, type, latitude, longitude, unit_id) VALUES (${siteId}::uuid, ${cid}::uuid, ${"S" + siteId.slice(0, 6)}, 'Port', ${"port" + siteId.slice(0, 6)}, 'point_of_entry', -15.7, 46.3, ${u.commune}::uuid)`);
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${formId}::uuid, ${cid}::uuid, ${"a" + formId.slice(0, 8)}, 'FMR', ${projectId}::uuid)`);
    // 12 records in the last days, 3 per day over 4 days, plus a lower earlier period for the delta.
    const today = todayInZone();
    for (let d = 0; d < 8; d++) {
      for (let k = 0; k < (d < 4 ? 3 : 1); k++) {
        await db.execute(sql`
          INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, unit_id, unit_level, site_id)
          VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, ${cid}::uuid, ${projectId}::uuid, ${formId}::uuid, now(), 'webhook', ${JSON.stringify({ sex: k % 2 ? "m" : "f", n: 2 })}::jsonb, 'x',
            (${today}::date - ${d}::int), ${u.commune}::uuid, 'commune', ${siteId}::uuid)`);
      }
    }
  });
  afterAll(async () => {
    await closeDb(db);
  });

  let indicatorId = "";
  let thresholdId = "";
  let alertId = "";
  let defaultDashboardId = "";

  it("refuses anonymous calls and cross-origin writes", async () => {
    expect((await call(indicatorsRoute, "GET", `/api/analytics/indicators${qs()}`)).status).toBe(401);
    const evil = await call(thresholdsRoute, "POST", "/api/analytics/thresholds", { as: manager, body: {}, origin: "https://evil.example" });
    expect(evil.status).toBe(403);
  });

  it("creates indicators for managers only and lists them with contract fields", async () => {
    const body = { projectId, code: "arrivals", name: { fr: "Arrivées", en: "Arrivals" }, unit: { fr: "voyageurs" }, definition: { kind: "count" }, display: { kpi: true, mapLayer: true, theme: "Flux", direction: "higher_is_worse", decimals: 0, sortOrder: 1 } };
    expect((await call(indicatorsRoute, "POST", "/api/analytics/indicators", { as: analyst, body })).status).toBe(403);
    const created = await call(indicatorsRoute, "POST", "/api/analytics/indicators", { as: manager, body });
    expect(created.status).toBe(201);
    indicatorId = created.body.id;
    expect(created.body).toMatchObject({ code: "arrivals", kind: "count", label: "Arrivées", unit: "voyageurs", rebuildPending: true });
    const list = await call(indicatorsRoute, "GET", `/api/analytics/indicators${qs({ locale: "en" })}`, { as: analyst });
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({ code: "arrivals", name: "Arrivals", dimensions: ["none", "time", "site", "adminUnit"] });
    expect((await call(indicatorsRoute, "GET", `/api/analytics/indicators${qs()}`, { as: outsider })).status).toBe(404);
    expect((await call(indicatorsRoute, "GET", "/api/analytics/indicators", { as: analyst })).status).toBe(422);
    await refreshProject(db, projectId);
  });

  it("answers /query, /context and /widgets/query with the as-of and provisional fields", async () => {
    const today = todayInZone();
    const total = await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId: "arrivals", lastDays: "8" })}`, { as: analyst });
    expect(total.status).toBe(200);
    expect(total.body).toMatchObject({ value: 16, provisionalShare: 1, minCount: 5, source: "aggregates" });
    expect(typeof total.body.asOf).toBe("string");
    const series = await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId, groupBy: "time", from: today, to: today })}`, { as: analyst });
    expect(series.body.series[0].points).toEqual([{ x: today, y: 3 }]);
    const bySite = await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId, groupBy: "site" })}`, { as: analyst });
    expect(bySite.body.series[0].points[0]).toMatchObject({ label: "Port", y: 16 });
    expect((await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId, fields: "not json" })}`, { as: analyst })).status).toBe(422);
    expect((await call(queryRoute, "GET", `/api/analytics/query${qs({ indicatorId: "arrivals" })}`, { as: outsider })).status).toBe(404);
    const ctx = await call(contextRoute, "GET", `/api/analytics/context${qs()}`, { as: analyst });
    expect(ctx.body).toMatchObject({ project: { id: projectId }, indicators: 1 });
    const w = await call(widgetsQueryRoute, "POST", "/api/analytics/widgets/query", { as: analyst, body: { projectId, widget: { type: "kpi", indicatorId } } });
    expect(w.body.data).toMatchObject({ type: "kpi", kpi: { value: 16 } });
  });

  it("serves the map contract", async () => {
    const today = todayInZone();
    const layers = await call(layersRoute, "GET", `/api/analytics/map/layers${qs()}`, { as: analyst });
    expect(Array.isArray(layers.body)).toBe(true);
    expect(layers.body[0]).toMatchObject({ id: "Flux" });
    expect(layers.body[0].indicators[0]).toMatchObject({ id: indicatorId, kind: "count", unit: "voyageurs" });
    const tl = await call(timelineRoute, "GET", `/api/analytics/map/timeline${qs({ indicator: indicatorId })}`, { as: analyst });
    expect(tl.body.steps).toEqual(["day", "week", "month"]);
    expect(tl.body.valueByPeriod.length).toBeGreaterThan(0);
    // The month step only counts the fixture days that fall in the current month (3 a day for 4 days, then 1 a day):
    // on the 1st of a month that is 3, not 16, so the expectation follows the calendar.
    const dayOfMonth = Number(today.slice(8, 10));
    const monthValue = Array.from({ length: Math.min(8, dayOfMonth) }, (_, d) => (d < 4 ? 3 : 1)).reduce((a, b) => a + b, 0);
    const ch = await call(choroplethRoute, "GET", `/api/analytics/map/choropleth${qs({ indicator: indicatorId, day: today, step: "month", level: "district" })}`, { as: analyst });
    const item = ch.body.items.find((i: { name: string }) => i.name === "Mahajanga I");
    expect(item).toMatchObject({ value: monthValue, thresholdBreached: false, state: "provisional" });
    expect(ch.body.asOf).toBeTruthy();
    const sy = await call(symbolsRoute, "GET", `/api/analytics/map/symbols${qs({ indicator: indicatorId, day: today, step: "month" })}`, { as: analyst });
    expect(sy.body.items[0]).toMatchObject({ siteId, name: "Port", value: monthValue, lon: 46.3, lat: -15.7, symbol: "poe" });
    const code = item.unitCode as string;
    const unit = await call(unitRoute, "GET", `/api/analytics/unit/${code}${qs({ indicator: indicatorId, day: today, step: "month", level: "district" })}`, { as: analyst, params: { code } });
    // The unit panel applies the small-cell threshold (minCount 5): the value is masked while the month holds fewer records.
    expect(unit.body).toMatchObject({ kind: "unit", name: "Mahajanga I", value: monthValue >= 5 ? monthValue : null, recordCount: monthValue, minCount: 5 });
    const site = await call(siteRoute, "GET", `/api/analytics/site/${siteId}${qs({ indicator: indicatorId, day: today, step: "month" })}`, { as: analyst, params: { id: siteId } });
    expect(site.body).toMatchObject({ kind: "site", name: "Port", siteHref: `/fmp?site=${siteId}`, silentAfterHours: 48 });
    expect(typeof site.body.lastSubmissionAt).toBe("string");
    expect(ch.body.items[0]).toHaveProperty("previousValue");
    expect(tl.body.alerts).toEqual(expect.any(Array));
    // Flows: the project has no monitoring point configuration, so no indicator is resolved and nothing is invented.
    const flows = await call(flowsRoute, "GET", `/api/analytics/map/flows${qs({ day: today, step: "month", direction: "in" })}`, { as: analyst });
    expect(flows.status).toBe(200);
    expect(flows.body).toMatchObject({ direction: "in", level: "region", indicatorId: null, items: [], abroad: [], minCount: 5 });
    expect((await call(flowsRoute, "GET", `/api/analytics/map/flows${qs({ direction: "sideways" })}`, { as: analyst })).status).toBe(422);
    expect((await call(flowsRoute, "GET", `/api/analytics/map/flows${qs()}`, { as: outsider })).status).toBe(404);
    expect((await call(flowsRoute, "GET", "/api/analytics/map/flows", { as: null })).status).toBe(401);
  });

  it("protects records and exports by role and audits both", async () => {
    const individual = await call(recordsRoute, "GET", `/api/analytics/records${qs({ indicatorId, individual: "true", limit: "3" })}`, { as: manager });
    expect(individual.status).toBe(403);
    const ok = await call(recordsRoute, "GET", `/api/analytics/records${qs({ indicatorId, individual: "true", limit: "3" })}`, { as: analyst });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ individualLevel: true, total: 16 });
    expect(ok.body.rows).toHaveLength(3);
    const agg = await call(recordsRoute, "GET", `/api/analytics/records${qs({ indicatorId })}`, { as: analyst });
    expect(agg.body.individualLevel).toBe(false);
    const csv = await call(exportRoute, "GET", `/api/analytics/export${qs({ indicatorId, format: "csv", groupBy: "time" })}`, { as: analyst });
    expect(csv.status).toBe(200);
    expect(csv.res.headers.get("content-type")).toContain("text/csv");
    expect(csv.res.headers.get("content-disposition")).toContain(".csv");
    expect(String(csv.body)).toContain("# Data as of");
    const xlsx = await call(exportRoute, "GET", `/api/analytics/export${qs({ indicatorId, format: "xlsx" })}`, { as: manager });
    expect(xlsx.res.headers.get("content-type")).toContain("spreadsheetml");
    const audit = (await db.execute(sql`SELECT action FROM audit_events WHERE project_id = ${projectId}::uuid AND action LIKE 'analytics.%' ORDER BY id`)).rows.map((r) => (r as { action: string }).action);
    expect(audit).toEqual(["analytics.drilldown_records", "analytics.export", "analytics.export"]);
  });

  it("manages thresholds and alerts end to end with the contract of the admin screens", async () => {
    const body = { projectId, name: "Surge", indicatorId, rule: { type: "absolute", operator: "gt", value: 2, windowDays: 1 }, targetLevel: "district", severity: "critical", recipients: [{ channel: "email", address: "ops@example.test" }] };
    expect((await call(thresholdsRoute, "POST", "/api/analytics/thresholds", { as: analyst, body })).status).toBe(403);
    const created = await call(thresholdsRoute, "POST", "/api/analytics/thresholds", { as: manager, body });
    expect(created.status).toBe(201);
    thresholdId = created.body.id;
    const patched = await call(thresholdRoute, "PATCH", `/api/analytics/thresholds/${thresholdId}`, { as: manager, body: { rule: { type: "absolute", operator: "gt", value: 1, windowDays: 1 } }, params: { id: thresholdId } });
    expect(patched.body.rule.value).toBe(1);
    expect(patched.body.recipients).toHaveLength(1); // untouched by the PATCH
    expect((await call(thresholdRoute, "PATCH", `/api/analytics/thresholds/${thresholdId}`, { as: analyst, body: { enabled: false }, params: { id: thresholdId } })).status).toBe(403);
    const list = await call(thresholdsRoute, "GET", `/api/analytics/thresholds${qs()}`, { as: analyst });
    expect(list.body.items).toHaveLength(1);

    await evaluateProject(db, projectId);
    const alerts = await call(alertsRoute, "GET", `/api/analytics/alerts${qs({ status: "active", limit: "10", offset: "0" })}`, { as: analyst });
    expect(alerts.body.total).toBe(1);
    expect(alerts.body.items[0]).toMatchObject({ status: "open", severity: "critical", targetName: "Mahajanga I" });
    alertId = alerts.body.items[0].id;
    const choro = await call(choroplethRoute, "GET", `/api/analytics/map/choropleth${qs({ indicator: indicatorId, day: todayInZone(), step: "month" })}`, { as: analyst });
    expect(choro.body.items.find((i: { name: string }) => i.name === "Mahajanga I")).toMatchObject({ thresholdBreached: true, alertCount: 1, alertSeverity: "critical" });

    const ack = await call(ackRoute, "POST", `/api/analytics/alerts/${alertId}/acknowledge`, { as: analyst, body: { note: "on it" }, params: { id: alertId } });
    expect(ack.status).toBe(200);
    expect(ack.body).toMatchObject({ status: "acknowledged", acknowledgeNote: "on it", acknowledgedBy: { id: analyst.id } });
    expect((await call(ackRoute, "POST", `/api/analytics/alerts/${alertId}/acknowledge`, { as: analyst, params: { id: alertId } })).status).toBe(409);
    const detail = await call(alertRoute, "GET", `/api/analytics/alerts/${alertId}`, { as: manager, params: { id: alertId } });
    expect(detail.body.events.map((e: { type: string }) => e.type)).toEqual(["raised", "notified", "acknowledged"]);
    expect((await call(alertRoute, "GET", `/api/analytics/alerts/${alertId}`, { as: outsider, params: { id: alertId } })).status).toBe(404);

    const del = await call(thresholdRoute, "DELETE", `/api/analytics/thresholds/${thresholdId}`, { as: manager, params: { id: thresholdId } });
    expect(del.body).toEqual({ ok: true });
    const audit = (await db.execute(sql`SELECT action FROM audit_events WHERE entity_type IN ('threshold', 'alert') AND project_id = ${projectId}::uuid ORDER BY id`)).rows.map((r) => (r as { action: string }).action);
    expect(audit).toEqual(["threshold.create", "threshold.update", "alert.acknowledge", "threshold.delete"]);
  });

  it("manages dashboards with the contract of the dashboards front-end", async () => {
    const list = await call(dashboardsRoute, "GET", `/api/analytics/dashboards${qs()}`, { as: analyst });
    expect(list.body.items).toHaveLength(1);
    defaultDashboardId = list.body.items[0].id;
    expect(list.body.items[0]).toMatchObject({ isDefault: true, visibility: "project", ownerId: null, projectId });
    const full = await call(dashboardRoute, "GET", `/api/analytics/dashboards/${defaultDashboardId}`, { as: analyst, params: { id: defaultDashboardId } });
    expect(full.body.widgets.map((x: { type: string }) => x.type)).toEqual(["keyFigure", "map", "timeSeries"]);

    const draft = { name: "Mine", visibility: "private", filters: { validatedOnly: true }, widgets: [{ type: "keyFigure", title: "Arrivals", layout: { w: 3, h: 1 }, indicatorId, filters: {}, options: {} }] };
    const created = await call(dashboardsRoute, "POST", "/api/analytics/dashboards", { as: analyst, body: { projectId, ...draft } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ visibility: "private", ownerId: analyst.id, filters: { validatedOnly: true } });
    const id = created.body.id as string;
    const put = await call(dashboardRoute, "PUT", `/api/analytics/dashboards/${id}`, { as: analyst, body: { ...draft, visibility: "project", name: "Shared" }, params: { id } });
    expect(put.body).toMatchObject({ name: "Shared", visibility: "project" });
    expect((await call(dashboardRoute, "PUT", `/api/analytics/dashboards/${id}`, { as: outsider, body: draft, params: { id } })).status).toBe(404);
    expect((await call(dashboardRoute, "PUT", `/api/analytics/dashboards/${id}`, { as: analyst, body: { ...draft, unknownKey: 1 }, params: { id } })).status).toBe(422);

    const reset = await call(resetRoute, "POST", `/api/analytics/dashboards/${defaultDashboardId}/reset`, { as: manager, params: { id: defaultDashboardId } });
    expect(reset.status).toBe(200);
    expect((await call(resetRoute, "POST", `/api/analytics/dashboards/${id}/reset`, { as: manager, params: { id } })).status).toBe(409);
    expect((await call(dashboardRoute, "DELETE", `/api/analytics/dashboards/${defaultDashboardId}`, { as: manager, params: { id: defaultDashboardId } })).status).toBe(409);
    expect((await call(dashboardRoute, "DELETE", `/api/analytics/dashboards/${id}`, { as: analyst, params: { id } })).body).toEqual({ ok: true });
  });
  it("tells where the data of a form are used, from the stored configuration only", async () => {
    const cid = await countryId(db);
    const pid = await makeProject(db, cid);
    const world = { countryId: cid, projectId: pid } as World;
    const boss = await makeUser(db, cid, [{ role: "project_manager", projectId: pid }]);
    const reader = await makeUser(db, cid, [{ role: "hq_reviewer", projectId: pid }]);
    for (const x of [boss, reader]) await login(x);
    const bySex = await makeIndicator(db, world, "by_sex", { kind: "breakdown", field: "sex", filter: { op: "and", conditions: [{ op: "gte", field: "n", value: 1 }, { op: "not", condition: { op: "missing", field: "site" } }] } }, { formKey: "usage-fmr", display: { mapLayer: true, sortOrder: 1 } });
    const everything = await makeIndicator(db, world, "all_records", { kind: "count" }, { display: { sortOrder: 2 } });
    const share = await makeIndicator(db, world, "share", { kind: "ratio", numerator: { kind: "sum", field: "n", filter: { op: "eq", field: "sex", value: "f" } }, denominator: { kind: "count" }, scale: 100 }, { formKey: "usage-fmr", display: { sortOrder: 3 } });
    await makeIndicator(db, world, "other_form", { kind: "sum", field: "n" }, { formKey: "usage-fms" });
    const board = async (name: string, shared: boolean, owner: string | null, indicator: string, extra: string[] = []) => {
      const d = (await db.execute(sql`INSERT INTO dashboards (country_id, project_id, name, shared, owner_id) VALUES (${cid}::uuid, ${pid}::uuid, ${name}, ${shared}, ${owner}::uuid) RETURNING id`)).rows[0] as { id: string };
      await db.execute(sql`INSERT INTO dashboard_widgets (dashboard_id, type, indicator_id, indicator_ids) VALUES (${d.id}::uuid, 'kpi', ${indicator}::uuid, ${sql.raw(`ARRAY[${extra.map((e) => `'${e}'`).join(",")}]::uuid[]`)})`);
      return d.id;
    };
    const shared = await board("Shared board", true, null, bySex, [share]);
    await board("Private board", false, boss.id, everything);
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{analytics}', ${JSON.stringify({ sitePages: { entries: "by_sex", transport: "by_sex", exits: "missing_code" } })}::jsonb) WHERE id = ${pid}::uuid`);

    // The two forms and their questions: the register has "n", "sex" and "site"; the survey has "n" only.
    const formWith = async (assetUid: string, questions: string[]) => {
      const form = (await db.execute(sql`INSERT INTO forms (country_id, asset_uid, name) VALUES (${cid}::uuid, ${assetUid}, ${assetUid}) RETURNING id`)).rows[0] as { id: string };
      const version = (await db.execute(sql`INSERT INTO form_versions (form_id, version_number, kobo_version_id, content, content_hash) VALUES (${form.id}::uuid, 1, ${`v-${assetUid}`}, '{}'::jsonb, ${`h-${assetUid}`}) RETURNING id`)).rows[0] as { id: string };
      for (const q of questions) await db.execute(sql`INSERT INTO form_fields (form_version_id, path, name, kind, type, data_type, position) VALUES (${version.id}::uuid, ${`grp/${q}`}, ${q}, 'question', 'text', 'text', ${questions.indexOf(q)})`);
    };
    await formWith("usage-fmr", ["n", "sex", "site"]);
    await formWith("usage-fms", ["n"]);
    const projectWide = await makeIndicator(db, world, "by_age", { kind: "breakdown", field: "age", filter: { op: "eq", field: "sex", value: "f" } }, { display: { sortOrder: 4 } });

    const path = (form: string) => "/api/analytics/form-usage?" + new URLSearchParams({ projectId: pid, formId: form }).toString();
    const seen = await call(formUsageRoute, "GET", path("usage-fmr"), { as: reader });
    expect(seen.status).toBe(200);
    // Indicators of this form and those that read every form, never the indicator of another form.
    expect(seen.body.indicators.map((i: Json) => i.code)).toEqual(["by_sex", "all_records", "share", "by_age"]);
    const [sex, all, ratio, age] = seen.body.indicators as Json[];
    // A project-wide indicator is shown with the questions this form has ("sex"), not with those it lacks ("age").
    expect(age).toMatchObject({ id: projectWide, formOnly: false, fields: ["sex"] });
    expect(sex).toMatchObject({ id: bySex, kind: "breakdown", formOnly: true, fields: ["n", "sex", "site"], views: { map: true, sitePages: ["entries", "transport"], thresholds: 0 } });
    expect(sex.views.dashboards).toEqual([{ id: shared, name: "Shared board", isDefault: false }]);
    // A plain count reads no field; a private dashboard of someone else is not disclosed to a reader.
    expect(all).toMatchObject({ id: everything, formOnly: false, fields: [], views: { dashboards: [], map: false, sitePages: [] } });
    expect(ratio).toMatchObject({ id: share, fields: ["n", "sex"] });
    expect(ratio.views.dashboards.map((d: Json) => d.name)).toEqual(["Shared board"]);
    // Who configures the project sees every dashboard of the project.
    const managed = await call(formUsageRoute, "GET", path("usage-fmr"), { as: boss });
    expect(managed.body.indicators[1].views.dashboards.map((d: Json) => d.name)).toEqual(["Private board"]);
    // Another form of the project: its own indicator and the project-wide one.
    // The survey has neither "sex" nor "age": the project-wide breakdown is not fed by it and is left out.
    expect((await call(formUsageRoute, "GET", path("usage-fms"), { as: reader })).body.indicators.map((i: Json) => i.code).sort()).toEqual(["all_records", "other_form"]);
    expect((await call(formUsageRoute, "GET", path("no-such-form"), { as: reader })).status).toBe(404);
    expect((await call(formUsageRoute, "GET", path("usage-fmr"), { as: outsider })).status).toBe(404);
    expect((await call(formUsageRoute, "GET", path("usage-fmr"), { as: null })).status).toBe(401);
    expect((await call(formUsageRoute, "GET", `/api/analytics/form-usage?projectId=${pid}`, { as: reader })).status).toBe(422);
  });
});
