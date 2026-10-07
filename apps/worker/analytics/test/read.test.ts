import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@mdp/db";
import { refreshProject } from "../src/compute";
import { drillAggregate, drillRecords } from "../src/drilldown";
import { clearFactCache } from "../src/facts";
import { findIndicator, type IndicatorRecord } from "../src/indicators";
import { readBreakdown, readChoropleth, readKpi, readPanel, readSeries, readSymbols, readTimeline, resolveFilters, type ReadContext } from "../src/read";
import { evaluateWidget } from "../src/widgets";
import { addObservations, closeDb, describeDb, makeIndicator, makeWorld, openDb, SRC, type ObsInput, type World } from "./helpers";

describeDb("dashboard and map reads (BE-22, BE-23)", () => {
  let db: Db;
  let w: World;
  let c: ReadContext & { countryId: string };
  let count: IndicatorRecord;
  let travellers: IndicatorRecord;
  let share: IndicatorRecord;
  let transport: IndicatorRecord;
  const TODAY = "2026-03-20";

  const f = (extra: Record<string, unknown> = {}) => resolveFilters(extra as never, "day", TODAY);

  beforeAll(async () => {
    db = openDb();
    w = await makeWorld(db);
    c = { db, src: SRC, today: TODAY, countryId: w.countryId };
    const ids = {
      count: await makeIndicator(db, w, "interviews", { kind: "count" }, { unit: { fr: "entretiens" }, display: { decimals: 0 } }),
      travellers: await makeIndicator(db, w, "travellers", { kind: "sum", field: "n" }, { drilldownFields: ["sex"] }),
      share: await makeIndicator(db, w, "female_share", { kind: "ratio", numerator: { kind: "count", filter: { op: "eq", field: "sex", value: "f" } }, denominator: { kind: "count" }, scale: 100 }, { display: { decimals: 1 } }),
      transport: await makeIndicator(db, w, "transport", { kind: "breakdown", field: "transport" }),
    };
    // Day i has i+1 records in district A1 (sites alternate), then two records in B1 / B2 on the last day.
    const days = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-10", "2026-03-11"];
    const list: ObsInput[] = [];
    for (const [i, day] of days.entries()) {
      for (let k = 0; k <= i; k++) {
        list.push({ day, district: w.districts.a1, site: k % 2 ? w.sites.s2 : w.sites.s1, state: i < 3 ? "validated" : "provisional", data: { n: 10, sex: k % 2 ? "m" : "f", transport: k % 2 ? "bus" : "air" } });
      }
    }
    list.push({ day: "2026-03-11", district: w.districts.b1, site: w.sites.s3, state: "provisional", data: { n: 4, sex: "f", transport: "bus" } });
    list.push({ day: "2026-03-11", district: w.districts.b2, state: "provisional", data: { n: 1, sex: "m", transport: "air" } });
    await addObservations(db, w, list);
    await refreshProject(db, w.projectId, { src: SRC });
    const get = async (id: string) => (await findIndicator(db, id))!;
    count = await get(ids.count);
    travellers = await get(ids.travellers);
    share = await get(ids.share);
    transport = await get(ids.transport);
    clearFactCache();
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("returns a daily series with gaps filled, as-of timestamp and provisional share (R-DB-6)", async () => {
    const r = await readSeries(c, count, f({ period: { from: "2026-03-01", to: "2026-03-12" } }));
    expect(r.data.points).toHaveLength(12);
    expect(r.data.points.find((p) => p.t === "2026-03-04")?.value).toBe(0);
    expect(r.data.points.find((p) => p.t === "2026-03-11")?.value).toBe(7);
    expect(r.meta.asOf).not.toBeNull();
    expect(r.meta.nRecords).toBe(17);
    expect(r.meta.provisionalShare).toBeCloseTo(11 / 17, 5);
    expect(r.meta.stateBreakdown).toEqual({ validated: 6, provisional: 11 });
    expect(r.meta.source).toBe("aggregates");
  });

  it("honours the validated-only toggle", async () => {
    const r = await readSeries(c, count, f({ validatedOnly: true }));
    expect(r.meta.nRecords).toBe(6);
    expect(r.meta.provisionalShare).toBe(0);
  });

  it("reads weekly and monthly grains from the stored roll-ups", async () => {
    const week = await readSeries(c, count, f({ grain: "week" }));
    expect(week.data.points.map((p) => [p.t, p.value])).toEqual([["2026-02-23", 1], ["2026-03-02", 5], ["2026-03-09", 11]]);
    const month = await readSeries(c, count, { ...f(), grain: "month" });
    expect(month.data.points.map((p) => [p.t, p.value])).toEqual([["2026-03-01", 17]]);
  });

  it("computes key figures, ratios and the change over a window", async () => {
    const k = await readKpi(c, count, f(), 7);
    expect(k.data.value).toBe(17);
    expect(k.data.delta).toEqual({ windowDays: 7, previous: 11, changePct: -100 });
    const s = await readKpi(c, travellers, f());
    expect(s.data.value).toBe(155);
    const r = await readKpi(c, share, f());
    expect(r.data.value).toBeCloseTo(58.82, 1);
  });

  it("builds the choropleth with a stable legend, alerts and no-data units (R-MP-2, R-MP-4)", async () => {
    const r = await readChoropleth(c, count, f(), { level: "district", countryId: w.countryId });
    const byId = (id: string) => r.data.items.find((i) => i.unitId === id);
    expect(r.data.items.length).toBeGreaterThanOrEqual(4);
    expect(byId(w.districts.a1)?.value).toBe(15);
    expect(byId(w.districts.a2)?.value).toBeNull();
    expect(byId(w.districts.a2)?.class).toBeNull();
    expect(byId(w.districts.a1)?.class).toBe(r.data.legend.classes - 1);
    expect(r.data.legend.breaks.length).toBeGreaterThan(0);
    expect(byId(w.districts.b1)?.allProvisional).toBe(true);
    expect(byId(w.districts.a1)?.provisionalShare).toBeCloseTo(9 / 15, 5);
    // The legend does not move with the selected period (time slider).
    const day = await readChoropleth(c, count, f({ period: { from: "2026-03-01", to: "2026-03-01" } }), { level: "district", countryId: w.countryId });
    expect(day.data.legend.breaks).toEqual(r.data.legend.breaks);
  });

  it("returns proportional symbols per site with coordinates (R-MP-3)", async () => {
    const r = await readSymbols(c, count, f(), { countryId: w.countryId });
    expect(r.data.map((s) => [s.name, s.value])).toEqual([["Site 1", 9], ["Site 2", 6], ["Site 3", 1]]);
    expect(r.data[0]?.lon).toBeCloseTo(46.1);
    const inDistrict = await readSymbols(c, count, f({ unitId: w.districts.b1 }), { countryId: w.countryId });
    expect(inDistrict.data.map((s) => s.name)).toEqual(["Site 3"]);
  });

  it("returns the timeline of the slider, cumulative on request (R-MP-6)", async () => {
    const t = await readTimeline(c, count, f({ period: { from: "2026-03-01", to: "2026-03-11" } }), true);
    expect(t.data.periods).toHaveLength(11);
    expect(t.data.valueByPeriod.at(-1)?.value).toBe(17);
  });

  it("fills the side panel and applies the small-cell floor (R-MP-5, R-NF-13)", async () => {
    const a1 = await readPanel(c, count, f({ unitId: w.districts.a1 }), { countryId: w.countryId });
    expect(a1.data.scope.name).toBe("District A1");
    expect(a1.data.value).toBe(15);
    expect(a1.data.suppressed).toBe(false);
    expect(a1.data.latest[0]).toMatchObject({ t: "2026-03-11", value: 5 });
    expect(a1.data.bySite.map((s) => [s.name, s.value])).toEqual(expect.arrayContaining([["Site 1", 9], ["Site 2", 6]]));
    expect(a1.data.stateBreakdown).toEqual({ validated: 6, provisional: 9 });
    expect(a1.data.lastUpdate).not.toBeNull();
    const b1 = await readPanel(c, count, f({ unitId: w.districts.b1 }), { countryId: w.countryId });
    expect(b1.data.suppressed).toBe(true);
    expect(b1.data.value).toBeNull();
    expect(b1.data.trend).toEqual([]);
    const site = await readPanel(c, count, f({ siteId: w.sites.s1 }), { countryId: w.countryId });
    expect(site.data.scope.parentName).toBe("District A1");
    const national = await readPanel(c, count, f(), { countryId: w.countryId });
    expect(national.data.value).toBe(17);
  });

  it("breaks down a question with base, missing and rounded percentages", async () => {
    const b = await readBreakdown(c, transport, f());
    expect(b.data.base).toBe(17);
    expect(b.data.items.map((i) => [i.key, i.count, i.sharePct])).toEqual([["air", 10, 59], ["bus", 7, 41]]);
    expect(b.data.items.reduce((a, i) => a + (i.sharePct ?? 0), 0)).toBe(100);
    const small = await readBreakdown(c, transport, f({ unitId: w.districts.b1 }));
    expect(small.data.suppressed).toBe(true);
    expect(small.data.items).toEqual([]);
  });

  it("serves field filters from observations, flagged and cached (R-DB-3)", async () => {
    const r = await readSeries(c, count, f({ fields: { op: "eq", field: "sex", value: "f" } }));
    expect(r.meta.source).toBe("observations");
    expect(r.data.points.reduce((a, p) => a + (p.value ?? 0), 0)).toBe(10);
    const again = await readSeries(c, count, f({ fields: { op: "eq", field: "sex", value: "f" } }));
    expect(again.data.points).toEqual(r.data.points);
    const other = await readKpi(c, count, f({ formKey: "does-not-exist" }));
    expect(other.data.value).toBe(0);
  });

  it("evaluates every widget type from configuration, local filters overriding global ones (R-DB-2, R-DB-4)", async () => {
    const wc = { ...c };
    const base = { indicatorIds: [] as string[], config: {}, filters: {} };
    const kpi = await evaluateWidget(wc, w.projectId, { ...base, type: "kpi", indicatorId: count.id }, { period: { from: "2026-03-10", to: "2026-03-11" } });
    expect(kpi.data).toMatchObject({ type: "kpi", kpi: { value: 11 } });
    const local = await evaluateWidget(wc, w.projectId, { ...base, type: "kpi", indicatorId: count.id, filters: { period: { from: "2026-03-01", to: "2026-03-01" } } }, { period: { from: "2026-03-10", to: "2026-03-11" } });
    expect(local.data).toMatchObject({ kpi: { value: 1 } });
    const bar = await evaluateWidget(wc, w.projectId, { ...base, type: "bar", indicatorId: count.id, config: { groupBy: "unit", unitLevel: "district" } }, {});
    expect(bar.data).toMatchObject({ type: "bar" });
    if (bar.data.type === "bar") expect(bar.data.items[0]).toMatchObject({ label: "District A1", value: 15 });
    const donut = await evaluateWidget(wc, w.projectId, { ...base, type: "donut", indicatorId: transport.id }, {});
    if (donut.data.type === "donut") expect(donut.data.items.map((i) => i.key)).toEqual(["air", "bus"]);
    const ts = await evaluateWidget(wc, w.projectId, { ...base, type: "timeseries", indicatorId: count.id, indicatorIds: [travellers.id] }, {});
    if (ts.data.type === "timeseries") expect(ts.data.series).toHaveLength(2);
    const st = await evaluateWidget(wc, w.projectId, { ...base, type: "stacked_bar", indicatorId: transport.id, config: { grain: "month" } }, {});
    if (st.data.type === "stacked_bar") expect(st.data.series.map((s) => s.key).sort()).toEqual(["air", "bus"]);
    const g = await evaluateWidget(wc, w.projectId, { ...base, type: "gauge", indicatorId: share.id, config: { gauge: { min: 0, max: 100 } } }, {});
    expect(g.data).toMatchObject({ type: "gauge", max: 100 });
    const tbl = await evaluateWidget(wc, w.projectId, { ...base, type: "table", indicatorId: count.id, config: { groupBy: "site" } }, {});
    if (tbl.data.type === "table") expect(tbl.data.rows).toHaveLength(3);
    const map = await evaluateWidget(wc, w.projectId, { ...base, type: "map", indicatorId: count.id }, {});
    expect(map.data.type).toBe("map");
    const text = await evaluateWidget(wc, w.projectId, { ...base, type: "text", indicatorId: null, config: { text: { fr: "Bonjour" } } }, {});
    expect(text.meta).toBeNull();
  });

  it("rejects widgets bound to an indicator of another project", async () => {
    const other = await makeWorld(db);
    await expect(evaluateWidget(c, other.projectId, { type: "kpi", indicatorId: count.id, indicatorIds: [], config: {}, filters: {} }, {})).rejects.toThrow();
  });

  it("drills down to aggregates (floor applied) and to restricted records", async () => {
    const agg = await drillAggregate(db, count, f(), { src: SRC, level: "district", limit: 50, offset: 0 });
    expect(agg.total).toBeGreaterThan(0);
    expect(agg.rows.some((r) => r.suppressed === true && r.value === null)).toBe(true);
    const rec = await drillRecords(db, travellers, f(), { src: SRC, level: "country", limit: 100, offset: 0 });
    expect(rec.total).toBe(17);
    expect(rec.columns.map((x) => x.key)).toContain("sex");
    expect(rec.columns.map((x) => x.key)).not.toContain("n");
    const filtered = await drillRecords(db, travellers, f({ period: { from: "2026-03-11", to: "2026-03-11" } }), { src: SRC, level: "district", unitIds: [w.districts.b1], limit: 10, offset: 0 });
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.rows[0]).toMatchObject({ district: "District B1", site: "Site 3", sex: "f" });
  });
});
