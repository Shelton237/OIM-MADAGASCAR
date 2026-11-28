import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db, RequestContext, SessionUser } from "@mdp/db";
import { dashboardDraftSchema, createDashboardSchema } from "@mdp/shared";
import { refreshProject } from "../src/compute";
import {
  contractIndicator,
  contractQuerySchema,
  filtersOf,
  mapChoropleth,
  mapDetail,
  flowsOverview,
  mapFlows,
  mapLayers,
  mapSymbols,
  mapTimeline,
  parseFieldsParam,
  projectForSite,
  runQuery,
  seriesBySite,
  shareTable,
  siteKpis,
  siteMeta,
  sitePagesConfig,
  siteProfile,
  siteSummary,
  surveyForms,
  surveyQuestions,
  surveySummary,
  type ContractContext,
} from "../src/contract";
import { createDashboard, deleteDashboard, getDashboard, listDashboards, replaceDashboard, resetDashboard } from "../src/dashboards";
import { clearFactCache } from "../src/facts";
import { contractContext, runExport, runRecords } from "../src/http";
import { indicatorView, listIndicators, findIndicator, createIndicator, updateIndicator } from "../src/indicators";
import { createAnalyticsProviders } from "../src/providers";
import { addObservations, closeDb, describeDb, makeIndicator, makeUser, makeWorld, openDb, SRC, type ObsInput, type World } from "./helpers";

describeDb("front-end contract (query, map, dashboards, sites, survey, providers)", () => {
  let db: Db;
  let w: World;
  let analyst: SessionUser;
  let manager: SessionUser;
  let reviewer: SessionUser;
  let c: ContractContext;
  const TODAY = "2026-03-20";
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.7", requestId: "req-c" });
  const q = (extra: Record<string, unknown> = {}) => contractQuerySchema.parse({ projectId: w.projectId, ...extra });
  const f = (extra: Record<string, unknown> = {}) => filtersOf(q(extra), TODAY);
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = openDb();
    w = await makeWorld(db);
    analyst = await makeUser(db, w.countryId, [{ role: "country_analyst", projectId: w.projectId }]);
    manager = await makeUser(db, w.countryId, [{ role: "project_manager", projectId: w.projectId }]);
    reviewer = await makeUser(db, w.countryId, [{ role: "hq_reviewer", projectId: w.projectId }]);
    c = { db, src: SRC, today: TODAY, countryId: w.countryId, user: analyst, locale: "fr" };

    const eq = (field: string, value: string) => ({ op: "eq" as const, field, value });
    ids.movements = await makeIndicator(db, w, "movements", { kind: "count" }, { formKey: "frm", unit: { fr: "mouvements", en: "movements" }, display: { kpi: true, mapLayer: true, theme: "Mobility", direction: "higher_is_worse" } });
    ids.entries = await makeIndicator(db, w, "entries", { kind: "count", filter: eq("dir", "in") });
    ids.exits = await makeIndicator(db, w, "exits", { kind: "count", filter: eq("dir", "out") });
    ids.share = await makeIndicator(db, w, "entries_share", { kind: "ratio", numerator: { kind: "count", filter: eq("dir", "in") }, denominator: { kind: "count" }, scale: 100 }, { formKey: "frm", display: { mapLayer: true, theme: "Mobility", decimals: 1 } });
    ids.origin = await makeIndicator(db, w, "origin", { kind: "breakdown", field: "origin" });
    ids.destination = await makeIndicator(db, w, "destination", { kind: "breakdown", field: "dest" });
    ids.transport = await makeIndicator(db, w, "transport", { kind: "breakdown", field: "transport" });
    ids.f30 = await makeIndicator(db, w, "female_u30", { kind: "count", filter: { op: "and", conditions: [eq("sex", "f"), { op: "lt", field: "age", value: 30 }] } });
    ids.m30 = await makeIndicator(db, w, "male_u30", { kind: "count", filter: { op: "and", conditions: [eq("sex", "m"), { op: "lt", field: "age", value: 30 }] } });
    ids.aware = await makeIndicator(
      db,
      w,
      "aware",
      { kind: "breakdown", field: "aware" },
      { formKey: "survey", display: { questionType: "yesno", favourable: "up", sortOrder: 1 } },
    );
    ids.source = await makeIndicator(db, w, "info_source", { kind: "breakdown", field: "source", multiple: true }, { formKey: "survey", display: { sortOrder: 2, choiceLabels: { radio: { fr: "Radio", en: "Radio" } } } });

    await db.execute(sql`UPDATE projects SET settings = ${JSON.stringify({
      analytics: {
        sitePages: {
          entries: "entries",
          exits: "exits",
          origin: "origin",
          destination: "destination",
          transport: "transport",
          silentAfterHours: 24,
          ageBands: [{ key: "u30", label: { fr: "Moins de 30 ans", en: "Under 30" }, female: "female_u30", male: "male_u30" }],
        },
      },
    })}::jsonb WHERE id = ${w.projectId}::uuid`);

    const list: ObsInput[] = [];
    const mv = (day: string, district: string, site: string, dir: string, n: number, extra: Record<string, unknown> = {}) => {
      for (let k = 0; k < n; k++) list.push({ day, district, site, state: day < "2026-03-05" ? "validated" : "provisional", data: { dir, sex: k % 2 ? "m" : "f", age: 20 + k, origin: k % 2 ? "Toamasina" : "Antananarivo", dest: "Mahajanga", transport: k % 2 ? "bus" : "air", ...extra } });
    };
    mv("2026-03-02", w.districts.a1, w.sites.s1, "in", 4);
    mv("2026-03-03", w.districts.a1, w.sites.s1, "in", 2);
    mv("2026-03-03", w.districts.a1, w.sites.s1, "out", 4);
    mv("2026-03-10", w.districts.a1, w.sites.s2, "in", 3);
    mv("2026-03-10", w.districts.b1, w.sites.s3, "out", 2);
    // Survey form records at site 1.
    for (let k = 0; k < 8; k++) list.push({ day: "2026-03-11", district: w.districts.a1, site: w.sites.s1, form: "survey", state: "provisional", data: { aware: k < 6 ? "yes" : "no", source: k % 2 ? "radio tv" : "radio" } });
    for (let k = 0; k < 2; k++) list.push({ day: "2026-03-11", district: w.districts.b1, site: w.sites.s3, form: "survey", state: "provisional", data: { aware: "yes", source: "tv" } });
    await addObservations(db, w, list);
    await refreshProject(db, w.projectId, { src: SRC });
    clearFactCache();
  });
  afterAll(async () => {
    await closeDb(db);
  });

  const ind = async (code: string) => (await findIndicator(db, ids[code] as string))!;

  it("lists indicators with contract fields: kind count|rate, resolved label and unit, dimensions", async () => {
    const list = (await listIndicators(db, analyst, w.projectId)).map((v) => contractIndicator(v, "en"));
    const mv = list.find((i) => i.code === "movements")!;
    expect(mv).toMatchObject({ kind: "count", name: "movements", label: "movements", unit: "movements", dimensions: ["none", "time", "site", "adminUnit"] });
    expect(list.find((i) => i.code === "entries_share")?.kind).toBe("rate");
    expect(list.find((i) => i.code === "origin")?.dimensions).toEqual(["none", "field", "time"]);
    expect(contractIndicator(indicatorView(await ind("movements")), "fr").unit).toBe("mouvements");
  });

  it("answers /query for every grouping with as-of, provisional share and small-cell floor", async () => {
    const movements = await ind("movements");
    const total = await runQuery(c, movements, f({ from: "2026-03-01", to: "2026-03-10" }), "none");
    expect(total.value).toBe(15);
    expect(total.previousValue).toBe(0);
    expect(total.asOf).not.toBeNull();
    expect(total.provisionalShare).toBeCloseTo(5 / 15, 5);
    expect(total.minCount).toBe(5);
    const time = await runQuery(c, movements, f({ step: "day", from: "2026-03-02", to: "2026-03-04" }), "time");
    expect(time.series?.[0]?.points.map((p) => [p.x, p.y])).toEqual([["2026-03-02", 4], ["2026-03-03", 6], ["2026-03-04", 0]]);
    const bySite = await runQuery(c, movements, f(), "site");
    const pts = bySite.series?.[0]?.points ?? [];
    expect(pts[0]).toMatchObject({ label: "Site 1", y: 10 });
    expect(pts.slice(1).map((p) => [p.y, p.suppressed])).toEqual([[null, true], [null, true]]);
    const byUnit = await runQuery(c, movements, f(), "adminUnit", "district");
    expect(byUnit.rows?.[0]).toMatchObject({ label: "District A1", value: 13 });
    expect(byUnit.rows?.find((r) => r.key === w.districts.b1)).toMatchObject({ value: null });
    const scoped = await runQuery(c, movements, f({ adminUnitIds: w.districts.a1 }), "none");
    expect(scoped.value).toBe(13);
    const twoUnits = await runQuery(c, movements, f({ adminUnitIds: `${w.districts.a1},${w.districts.b1}` }), "none");
    expect(twoUnits.value).toBe(15);
    const validated = await runQuery(c, movements, f({ validatedOnly: "true" }), "none");
    expect(validated.value).toBe(10);
    const rate = await runQuery(c, await ind("share"), f(), "none");
    expect(rate.value).toBeCloseTo((9 / 15) * 100, 1);
    const cats = await runQuery(c, await ind("origin"), f(), "field");
    expect(cats.base).toBe(15);
    expect(cats.series?.[0]?.points.map((p) => p.x).sort()).toEqual(["Antananarivo", "Toamasina"]);
    const stacked = await runQuery(c, await ind("transport"), f(), "time");
    expect(stacked.series?.map((s) => s.key).sort()).toEqual(["air", "bus"]);
    await expect(runQuery(c, movements, f(), "field")).rejects.toThrow();
  });

  it("filters on form fields in the dashboard format", async () => {
    const node = parseFieldsParam(JSON.stringify([{ field: "sex", op: "eq", values: ["f"] }, { field: "dir", op: "in", values: ["in"] }]));
    expect(node).toMatchObject({ op: "and" });
    const r = await runQuery(c, await ind("movements"), f({ fields: JSON.stringify([{ field: "dir", op: "eq", values: ["out"] }]) }), "none");
    expect(r.value).toBe(6);
    expect(r.source).toBe("observations");
    expect(parseFieldsParam(JSON.stringify({ op: "exists", field: "sex" }))).toEqual({ op: "exists", field: "sex" });
    expect(() => parseFieldsParam("not json")).toThrow();
  });

  it("builds the map contract: layers, timeline, choropleth by unit code, symbols, side panels", async () => {
    const layers = await mapLayers(await listIndicators(db, analyst, w.projectId), "fr");
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ id: "Mobility" });
    expect((layers[0]!.indicators as { kind: string }[]).map((i) => i.kind).sort()).toEqual(["count", "rate"]);

    const movements = await ind("movements");
    const tl = await mapTimeline(c, movements, f());
    expect(tl).toMatchObject({ start: "2026-03-02", end: "2026-03-10", steps: ["day", "week", "month"] });
    expect(tl.valueByPeriod.find((p) => p.date === "2026-03-03")?.value).toBe(6);

    const ch = await mapChoropleth(c, movements, f(), "2026-03-03", "week", "district");
    expect(ch.day).toBe("2026-03-02");
    const a1 = ch.items.find((i) => i.unitId === w.districts.a1)!;
    expect(a1).toMatchObject({ unitCode: "DISTRICT A1", value: 10, previousValue: 0, previousDay: "2026-02-23", thresholdBreached: false, state: "validated" });
    const next = await mapChoropleth(c, movements, f(), "2026-03-10", "week", "district");
    expect(next.items.find((i) => i.unitId === w.districts.a1)).toMatchObject({ value: 3, previousValue: 10 });
    expect(tl.alerts).toEqual([]);
    expect(ch.classification.breaks).toEqual(ch.legend.breaks);
    expect(ch.asOf).not.toBeNull();

    const sy = await mapSymbols(c, movements, f(), "2026-03-02", "month");
    expect(sy.items.map((s) => [s.name, s.value, s.unitCode])).toEqual([["Site 1", 10, "DISTRICT A1"], ["Site 2", 3, "DISTRICT A1"], ["Site 3", 2, "DISTRICT B1"]]);

    const unit = await mapDetail(c, movements, { kind: "unit", code: "DISTRICT A1", level: "district" }, f(), "2026-03-02", "month");
    expect(unit).toMatchObject({ kind: "unit", name: "District A1", level: "district", value: 13, recordCount: 13, minCount: 5, suppressed: false });
    expect(unit.indicator).toMatchObject({ id: movements.id, kind: "count", unit: "mouvements" });
    expect(unit.trend.length).toBeGreaterThan(0);
    expect(unit.stateBreakdown).toMatchObject({ validated: 10, provisional: 3 });
    const site = await mapDetail(c, movements, { kind: "site", id: w.sites.s3 }, f(), "2026-03-10", "day");
    expect(site.suppressed).toBe(true);
    expect(site).toMatchObject({ lastSubmissionAt: "2026-03-11T08:00:00.000Z", silentAfterHours: 24 });
    const s1 = await mapDetail(c, movements, { kind: "site", id: w.sites.s1 }, f(), "2026-03-03", "week");
    // A site shows its last 30 days, day by day.
    expect(s1.trend).toHaveLength(30);
    expect(s1.trend.at(-1)?.date).toBe("2026-03-08");
    expect(site.siteHref).toBe(`/fmp?site=${w.sites.s3}`);
    await expect(mapDetail(c, movements, { kind: "unit", code: "NOPE" }, f(), "2026-03-02", "day")).rejects.toMatchObject({ code: "not_found" });
  });

  it("serves origin-destination flows from the configured entries and exits indicators, with suppression and a fixed scale", async () => {
    const list = await listIndicators(db, analyst, w.projectId);
    const flagged = await mapLayers(list.map((v) => (v.code === "entries" || v.code === "exits" ? { ...v, display: { ...v.display, mapLayer: true, theme: "Flows" } } : v)), "fr", { in: "entries", out: "exits" });
    const flowLayer = flagged.find((l) => l.id === "Flows")!;
    expect((flowLayer.indicators as { id: string; flow?: string }[]).map((i) => [i.id, i.flow])).toEqual(
      expect.arrayContaining([
        [ids.entries, "in"],
        [ids.exits, "out"],
      ]),
    );

    const week1 = await mapFlows(c, w.projectId, f(), { direction: "in", level: "region", day: "2026-03-03", step: "week" });
    expect(week1).toMatchObject({ direction: "in", level: "region", indicatorId: ids.entries, from: "2026-03-02", to: "2026-03-08", previousFrom: "2026-02-23", total: 6, previousTotal: 0, scaleMax: 6, minCount: 5 });
    expect(week1.items).toEqual([{ originCode: "REGION A", destCode: null, siteId: w.sites.s1, name: "Region A", value: 6, previousValue: 0, suppressed: false }]);
    expect(week1.provisionalShare).toBe(0);

    // Three records only: the pair and the total are suppressed (R-NF-13), the fixed scale is unchanged.
    const week2 = await mapFlows(c, w.projectId, f(), { direction: "in", level: "district", day: "2026-03-10", step: "week" });
    expect(week2.items).toEqual([{ originCode: "DISTRICT A1", destCode: null, siteId: w.sites.s2, name: "District A1", value: null, previousValue: 0, suppressed: true }]);
    expect(week2.total).toBeNull();
    expect(week2.scaleMax).toBe(6);

    // Exits over a free range; a unit configured as "other countries" is returned apart with its label and anchor.
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics,map}', ${JSON.stringify({ abroadUnits: [{ code: "REGION B", label: { fr: "Autres pays", en: "Other countries" }, anchor: [43, -12] }] })}::jsonb) WHERE id = ${w.projectId}::uuid`);
    const out = await mapFlows(c, w.projectId, f({ from: "2026-03-01", to: "2026-03-10" }), { direction: "out", level: "region", step: "day" });
    // Both pairs are hidden (four and two records); together they are not a small cell, so the total may be shown.
    expect(out).toMatchObject({ indicatorId: ids.exits, from: "2026-03-01", to: "2026-03-10", total: 6, previousTotal: 0 });
    // One hidden pair beside a shown one: the total is hidden, or the pair would be the total minus the pair shown.
    const mixed = await mapFlows(c, w.projectId, f({ from: "2026-03-01", to: "2026-03-10" }), { direction: "in", level: "region", step: "day" });
    expect(mixed.items.map((i) => [i.siteId, i.value, i.suppressed])).toEqual([[w.sites.s1, 6, false], [w.sites.s2, null, true]]);
    expect(mixed.total).toBeNull();
    expect(out.items).toEqual([{ originCode: null, destCode: "REGION A", siteId: w.sites.s1, name: "Region A", value: null, previousValue: 0, suppressed: true }]);
    expect(out.abroad).toEqual([{ key: "REGION B", label: "Autres pays", anchor: [43, -12], value: null, previousValue: 0, suppressed: true }]);
    const validated = await mapFlows(c, w.projectId, f({ validatedOnly: "true" }), { direction: "in", level: "region", day: "2026-03-10", step: "week" });
    expect(validated.items).toEqual([]);
    expect(validated.total).toBe(0);
  });

  it("filters the flows by transport mode only when the flow records carry it, and keeps small cells hidden", async () => {
    const week = { direction: "in" as const, level: "region" as const, day: "2026-03-03", step: "week" as const };
    // Entries and transport read the same records here: the filter is offered, with the modes of the transport indicator.
    const all = await mapFlows(c, w.projectId, f(), week);
    expect(all.transport).toEqual({ configured: true, available: true, modes: [{ key: "air", label: "air" }, { key: "bus", label: "bus" }], selected: null });
    expect(all.total).toBe(6);
    // Three of the six entries of the week came by air: below the minimal cell size, so the pair and the total stay hidden.
    const air = await mapFlows(c, w.projectId, f(), { ...week, transport: "air" });
    expect(air.transport.selected).toBe("air");
    expect(air.items).toEqual([{ originCode: "REGION A", destCode: null, siteId: w.sites.s1, name: "Region A", value: null, previousValue: 0, suppressed: true }]);
    expect(air.total).toBeNull();
    // A pair below the minimal cell size never sets the scale of the widths: the scale would give its value away.
    expect(air.scaleMax).toBe(0);
    const none = await mapFlows(c, w.projectId, f(), { ...week, transport: "pirogue" });
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);

    // Difference attack: five entries of travellers under 23 in the week, three by air and two by bus. With a minimal
    // cell size of three, "air" alone could be shown, but the total (5) minus air (3) would reveal the two by bus:
    // the air pair and its total are hidden as well.
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics,minCellSize}', '3'::jsonb) WHERE id = ${w.projectId}::uuid`);
    try {
      const young = { fields: JSON.stringify({ op: "lt", field: "age", value: 23 }) };
      const whole = await mapFlows(c, w.projectId, f(young), week);
      expect(whole.items.map((i) => [i.value, i.suppressed])).toEqual([[5, false]]);
      expect(whole.total).toBe(5);
      for (const mode of ["air", "bus"]) {
        const part = await mapFlows(c, w.projectId, f(young), { ...week, transport: mode });
        expect(part.items.map((i) => [i.value, i.suppressed]), mode).toEqual([[null, true]]);
        expect(part.total, mode).toBeNull();
      }
    } finally {
      await db.execute(sql`UPDATE projects SET settings = settings #- '{analytics,minCellSize}' WHERE id = ${w.projectId}::uuid`);
    }

    // When the transport indicator reads another form than the flow indicator, the flow records do not carry the mode:
    // the filter is said to be unavailable and a request using it is refused, never answered with unfiltered flows.
    await db.execute(sql`UPDATE indicators SET form_key = 'survey' WHERE id = ${ids.transport}::uuid`);
    try {
      const other = await mapFlows(c, w.projectId, f(), week);
      expect(other.transport).toEqual({ configured: true, available: false, modes: [], selected: null });
      expect(other.total).toBe(6);
      await expect(mapFlows(c, w.projectId, f(), { ...week, transport: "air" })).rejects.toMatchObject({ code: "validation_failed" });
    } finally {
      await db.execute(sql`UPDATE indicators SET form_key = NULL WHERE id = ${ids.transport}::uuid`);
    }
  });

  it("gives the overview of the flows of the project: totals, weeks, transport and points, with small cells hidden", async () => {
    const o = await flowsOverview(c, w.projectId, f());
    // No "observed" indicator in this project: the passages are the entries plus the exits.
    expect(o.configured).toEqual({ observed: false, entries: true, exits: true, transport: true });
    // Entries: one point only is hidden (site 2), so the total of 9 minus the points shown would give it away: the total
    // is hidden, and with it the passages and the weekly entries, which add up to it. Exits: two points are hidden and
    // hold together as many records as the minimal cell size, so their sum may be known and the total of 6 stays.
    expect(o.totals).toEqual({ observed: { value: null, suppressed: true }, entries: { value: null, suppressed: true }, exits: { value: 6, suppressed: false } });
    expect(o.weekly.map((s) => s.key)).toEqual(["entries", "exits"]);
    expect(o.weekly[0]!.points.map((p) => [p.x, p.y])).toEqual([["2026-03-02", null], ["2026-03-09", null]]);
    expect(o.weekly[0]!.points.every((p) => p.suppressed === true)).toBe(true);
    expect(o.weekly[1]!.points.reduce((a, p) => a + (p.y ?? 0), 0)).toBe(6);
    expect(o.transport.rows.map((r) => r.key).sort()).toEqual(["air", "bus"]);
    // Per point: six entries at site 1 are shown, its four exits are below the minimal cell size, so its passages and
    // every share stay hidden (a share would let the hidden figure be deduced).
    const byId = new Map(o.sites.map((x) => [x.id, x]));
    expect(byId.get(w.sites.s1)).toMatchObject({ name: "Site 1", entries: { value: 6, suppressed: false }, exits: { value: null, suppressed: true }, passages: { value: null, suppressed: true }, share: null });
    expect(byId.get(w.sites.s2)).toMatchObject({ entries: { value: null, suppressed: true }, exits: { value: 0, suppressed: false }, share: null });
    expect(byId.get(w.sites.s3)).toMatchObject({ entries: { value: 0, suppressed: false }, exits: { value: null, suppressed: true } });
    // One point, one period: only that point is listed and its small total is hidden too.
    const one = await flowsOverview(c, w.projectId, f({ siteId: w.sites.s1, from: "2026-03-03", to: "2026-03-03" }));
    expect(one.sites.map((x) => x.id)).toEqual([w.sites.s1]);
    expect(one.totals).toEqual({ observed: { value: null, suppressed: true }, entries: { value: null, suppressed: true }, exits: { value: null, suppressed: true } });
    expect(one.weekly.every((s) => s.points.every((p) => p.y === null))).toBe(true);
    // With an "observed" indicator configured, the passages come from it.
    await db.execute(sql`UPDATE projects SET settings = jsonb_set(settings, '{analytics,sitePages,observed}', '"movements"'::jsonb) WHERE id = ${w.projectId}::uuid`);
    try {
      const withObserved = await flowsOverview(c, w.projectId, f());
      expect(withObserved.configured.observed).toBe(true);
      expect(withObserved.totals.observed).toEqual({ value: 15, suppressed: false });
      expect(new Map(withObserved.sites.map((x) => [x.id, x.passages])).get(w.sites.s1)).toEqual({ value: 10, suppressed: false });
      expect(withObserved.sites.every((x) => x.share === null)).toBe(true);
    } finally {
      await db.execute(sql`UPDATE projects SET settings = settings #- '{analytics,sitePages,observed}' WHERE id = ${w.projectId}::uuid`);
    }
  });

  it("serves the monitoring point screens from project configuration", async () => {
    const cfg = await sitePagesConfig(db, w.projectId);
    expect(cfg?.entries).toBe("entries");
    const kpis = await siteKpis(c, w.projectId, w.sites.s1, f());
    expect(kpis).toMatchObject({ entriesTotal: 6, exitsTotal: 4, entriesShare: 60, minCount: 5 });
    expect(kpis.dailyAverageObserved).toBe(5);
    const small = await siteKpis(c, w.projectId, w.sites.s3, f());
    expect(small.entriesTotal).toBeNull();
    const origins = await shareTable(c, w.projectId, w.sites.s1, cfg?.origin, f());
    expect(origins.base).toBe(10);
    expect(origins.rows.map((r) => r.share).reduce((a: number, b) => a + (b ?? 0), 0)).toBe(100);
    const profile = await siteProfile(c, w.projectId, w.sites.s1, f());
    expect(profile.directionShare).toEqual({ entries: 60, exits: 40 });
    expect(profile.femaleShareByAgeBand[0]).toMatchObject({ key: "u30", label: "Moins de 30 ans", base: 10 });
    // No "sex" indicator is configured: the overall split is the sum of the bands.
    expect(profile.sexShare).toMatchObject({ base: 10 });
    expect((profile.sexShare?.female ?? 0) + (profile.sexShare?.male ?? 0)).toBe(100);
    expect(profile.transportModes.length).toBe(2);
    const meta = await siteMeta(c, w.projectId, w.sites.s1);
    expect(meta.forms.map((x) => x.name).sort()).toEqual(["frm", "survey"]);
    expect(meta.silentAfterHours).toBe(24);
    expect(await siteSummary(c, w.projectId)).toMatchObject({ activeSites: 3 });
    const series = await seriesBySite(c, ["entries", "exits"], w.projectId, f({ siteIds: w.sites.s1, from: "2026-03-02", to: "2026-03-03" }));
    expect(series.series.map((s) => s.key)).toEqual(["entries", "exits"]);
    expect(series.series[0]?.points).toEqual([{ x: "2026-03-02", y: 4 }, { x: "2026-03-03", y: 2 }]);
    expect((await projectForSite(db, analyst, undefined, w.sites.s1, SRC)).id).toBe(w.projectId);
    await expect(projectForSite(db, await makeUser(db, w.countryId, []), undefined, w.sites.s1, SRC)).rejects.toMatchObject({ code: "not_found" });
  });

  it("serves the health survey screen: forms, questions on their own base, yes share", async () => {
    const forms = await surveyForms(c, w.projectId);
    expect(forms).toEqual([{ formId: "survey", name: "survey" }]);
    const qs = await surveyQuestions(c, w.projectId, "survey", f());
    expect(qs.map((x) => [x.questionKey, x.type, x.base])).toEqual([["aware", "yesno", 10], ["info_source", "multiple", 10]]);
    expect(qs[0]).toMatchObject({ yesShare: 80, favourable: "up" });
    const src = qs[1]!;
    expect(src.choices?.find((x) => x.choiceKey === "radio")).toMatchObject({ label: "Radio", count: 8 });
    const bySite = await surveyQuestions(c, w.projectId, "survey", f({ siteIds: w.sites.s3 }));
    expect(bySite[0]?.suppressed).toBe(true);
    const sum = await surveySummary(c, w.projectId, "survey", f());
    expect(sum).toMatchObject({ respondentCount: 10, minCount: 5 });
  });

  it("restricts records to permitted roles, audits record access and aggregates, exports CSV and XLSX", async () => {
    const agg = await runRecords(db, ctx(manager), q({ indicatorId: "movements", limit: 50 }), SRC);
    expect(agg).toMatchObject({ individualLevel: false, minCount: 5 });
    expect(agg.total).toBeGreaterThan(0);
    await expect(runRecords(db, ctx(manager), q({ indicatorId: "movements", individual: "true" }), SRC)).rejects.toMatchObject({ code: "forbidden" });
    const rec = await runRecords(db, ctx(analyst), q({ indicatorId: "movements", individual: "true", limit: 5 }), SRC);
    expect(rec.individualLevel).toBe(true);
    expect(rec.rows).toHaveLength(5);
    const [ev] = (await db.execute(sql`SELECT action, actor_id FROM audit_events WHERE action = 'analytics.drilldown_records' AND project_id = ${w.projectId}::uuid`)).rows as { action: string; actor_id: string }[];
    expect(ev?.actor_id).toBe(analyst.id);

    await expect(runExport(db, ctx(reviewer), q({ indicatorId: "movements" }), SRC)).rejects.toMatchObject({ code: "forbidden" });
    const csv = await runExport(db, ctx(analyst), q({ indicatorId: "movements", format: "csv", groupBy: "time" }), SRC);
    expect(csv.contentType).toContain("text/csv");
    expect(String(csv.body)).toContain("# Data as of");
    expect(String(csv.body)).toContain("2026-03-03");
    const xlsx = await runExport(db, ctx(analyst), q({ indicatorId: "movements", format: "xlsx", content: "aggregate" }), SRC);
    expect(xlsx.filename.endsWith(".xlsx")).toBe(true);
    expect(Buffer.isBuffer(xlsx.body) && xlsx.body.subarray(0, 2).toString()).toBe("PK");
    const audited = (await db.execute(sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'analytics.export' AND project_id = ${w.projectId}::uuid`)).rows[0] as { n: number };
    expect(audited.n).toBe(2);
  });

  it("manages dashboards: default per project, visibility, replace, reset, delete rules", async () => {
    const list = await listDashboards(db, analyst, w.projectId);
    expect(list).toHaveLength(1);
    const def = list[0]!;
    expect(def).toMatchObject({ isDefault: true, visibility: "project", ownerId: null });
    const full = await getDashboard(db, analyst, def.id);
    expect(full.widgets.map((x) => x.type)).toEqual(["keyFigure", "map", "timeSeries"]);
    expect(full.widgets[1]?.options.mapLayer).toBe("movements");
    expect(full.filters).toEqual({ period: { kind: "preset", preset: "last30" } });

    const draft = dashboardDraftSchema.parse({
      name: "Mine",
      visibility: "private",
      widgets: [{ type: "keyFigure", title: "Total", layout: { w: 3, h: 1 }, indicatorId: "movements", filters: { validatedOnly: true } }],
    });
    const mine = await createDashboard(db, ctx(analyst), createDashboardSchema.parse({ ...draft, projectId: w.projectId }));
    expect(mine).toMatchObject({ visibility: "private", ownerId: analyst.id, isDefault: false });
    expect(mine.widgets[0]).toMatchObject({ indicatorId: ids.movements, filters: { validatedOnly: true } });
    expect((await listDashboards(db, reviewer, w.projectId)).map((d) => d.name)).toEqual(["Default"]);
    expect((await listDashboards(db, manager, w.projectId)).map((d) => d.name).sort()).toEqual(["Default", "Mine"]);
    await expect(getDashboard(db, reviewer, mine.id)).rejects.toMatchObject({ code: "not_found" });

    const shared = await replaceDashboard(db, ctx(analyst), mine.id, dashboardDraftSchema.parse({ ...draft, visibility: "project", widgets: [...draft.widgets, { type: "text", title: "Note", layout: { w: 12, h: 1 }, options: { text: "hello" } }] }));
    expect(shared.visibility).toBe("project");
    expect(shared.widgets).toHaveLength(2);
    expect((await getDashboard(db, reviewer, mine.id)).name).toBe("Mine");
    await expect(replaceDashboard(db, ctx(reviewer), mine.id, draft)).rejects.toMatchObject({ code: "forbidden" });
    await expect(replaceDashboard(db, ctx(analyst), mine.id, dashboardDraftSchema.parse({ ...draft, widgets: [{ type: "keyFigure", title: "x", layout: { w: 3, h: 1 }, indicatorId: "unknown_code" }] }))).rejects.toMatchObject({ code: "validation_failed" });

    await replaceDashboard(db, ctx(manager), def.id, dashboardDraftSchema.parse({ name: "Default", visibility: "project", widgets: [] }));
    expect((await getDashboard(db, analyst, def.id)).widgets).toHaveLength(0);
    const restored = await resetDashboard(db, ctx(manager), def.id);
    expect(restored.widgets.map((x) => x.type)).toEqual(["keyFigure", "map", "timeSeries"]);
    await expect(resetDashboard(db, ctx(manager), mine.id)).rejects.toMatchObject({ code: "conflict" });
    await expect(deleteDashboard(db, ctx(manager), def.id)).rejects.toMatchObject({ code: "conflict" });
    await deleteDashboard(db, ctx(analyst), mine.id);
    const actions = (await db.execute(sql`SELECT action FROM audit_events WHERE entity_type = 'dashboard' AND project_id = ${w.projectId}::uuid ORDER BY id`)).rows.map((r) => (r as { action: string }).action);
    expect(actions).toEqual(["dashboard.create", "dashboard.update", "dashboard.update", "dashboard.update", "dashboard.delete"]);
  });

  it("changing an indicator definition increments its version and queues a rebuild, audited", async () => {
    const base = {
      projectId: w.projectId,
      code: "extra",
      name: { fr: "Extra" },
      formKey: null,
      definition: { kind: "count" as const },
      classification: { method: "quantile" as const, classes: 6 },
      display: { decimals: 0, kpi: false, sortOrder: 100, direction: "neutral" as const, mapLayer: false },
      drilldownFields: [],
    };
    const created = await createIndicator(db, ctx(manager), base);
    expect(created.rebuildPending).toBe(true);
    await refreshProject(db, w.projectId, { src: SRC });
    expect((await findIndicator(db, created.id))!.rebuild_pending).toBe(false);
    const upd = await updateIndicator(db, ctx(manager), created.id, { definition: { kind: "sum", field: "age" } });
    expect(upd).toMatchObject({ version: 2, rebuildPending: true, kind: "sum" });
    const plain = await updateIndicator(db, ctx(manager), created.id, { name: { fr: "Extra bis" } });
    expect(plain.version).toBe(2);
    await expect(createIndicator(db, ctx(analyst), { ...base, code: "nope" })).rejects.toMatchObject({ code: "forbidden" });
    const actions = (await db.execute(sql`SELECT action FROM audit_events WHERE entity_id = ${created.id} ORDER BY id`)).rows.map((r) => (r as { action: string }).action);
    expect(actions).toEqual(["indicator.create", "indicator.update", "indicator.update"]);
  });

  it("feeds reports and exports with aggregates only, honouring states and the data cut-off", async () => {
    const { indicators, batches } = createAnalyticsProviders(db, SRC);
    const period = { start: "2026-03-01", end: "2026-03-31", label: "March", type: "monthly" as const };
    const all = await indicators.getValues({ projectId: w.projectId, period, indicatorCodes: ["movements"], states: ["validated", "published", "provisional", "ingested", "under_review"] });
    const national = all.values.find((v) => v.geographyCode === "*")!;
    expect(national).toMatchObject({ value: 15, base: 15, dataState: "provisional" });
    // Small cells (default threshold 5, R-NF-15): B1 rests on 2 records; A1 is suppressed too, otherwise 15 - A1 gives B1.
    expect(all.values.find((v) => v.geographyCode === "DISTRICT B1")).toMatchObject({ value: null, suppressed: true, base: 2 });
    expect(all.values.find((v) => v.geographyCode === "DISTRICT A1")).toMatchObject({ value: null, suppressed: true });
    const [saved] = (await db.execute(sql`SELECT settings FROM projects WHERE id = ${w.projectId}::uuid`)).rows as { settings: Record<string, unknown> | null }[];
    await db.execute(sql`UPDATE projects SET settings = ${JSON.stringify({ ...(saved?.settings ?? {}), analytics: { ...((saved?.settings?.analytics as object) ?? {}), minCellSize: 0 } })}::jsonb WHERE id = ${w.projectId}::uuid`);
    const open = await indicators.getValues({ projectId: w.projectId, period, indicatorCodes: ["movements"], states: ["validated", "published", "provisional", "ingested", "under_review"] });
    await db.execute(sql`UPDATE projects SET settings = ${JSON.stringify(saved?.settings ?? {})}::jsonb WHERE id = ${w.projectId}::uuid`);
    expect(open.values.find((v) => v.geographyCode === "DISTRICT A1")).toMatchObject({ value: 13, base: 13 });
    expect(open.values.some((v) => v.suppressed)).toBe(false);
    const validated = await indicators.getValues({ projectId: w.projectId, period, indicatorCodes: ["movements"], states: ["validated", "published"] });
    expect(validated.values.find((v) => v.geographyCode === "*")).toMatchObject({ value: 10, dataState: "validated" });
    expect(validated.dataAsOf).toBe(all.dataAsOf);
    expect(new Date(all.dataAsOf).getTime()).toBeLessThanOrEqual(Date.now());
    const one = await indicators.getValues({ projectId: w.projectId, period, indicatorCodes: ["movements"], geographyCodes: ["DISTRICT B1"], states: ["validated", "published", "provisional"] });
    expect(one.values.map((v) => v.geographyCode)).toEqual(["DISTRICT B1"]);
    const rows = await batches.getRows({ projectId: w.projectId, period, indicatorCodes: ["movements"], states: ["validated", "published"] });
    expect(rows.every((r) => r.dataState === "validated" || r.dataState === "published")).toBe(true);
    expect(rows.map((r) => r.unitCode)).toEqual(["DISTRICT A1"]);
    expect(await batches.getProjectExportableStates?.(w.projectId)).toEqual(["validated", "published"]);
  });

  it("builds a contract context only for readable projects", async () => {
    await expect(contractContext(db, await makeUser(db, w.countryId, []), w.projectId, {})).rejects.toMatchObject({ code: "not_found" });
  });
});
