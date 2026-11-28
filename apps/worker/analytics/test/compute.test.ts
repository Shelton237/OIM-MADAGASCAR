import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { rebuildProject, refreshProject } from "../src/compute";
import { addObservations, aggRows, closeDb, describeDb, makeIndicator, makeWorld, openDb, SRC, type World } from "./helpers";
import type { Db } from "@mdp/db";

describeDb("incremental aggregates (BE-21)", () => {
  let db: Db;
  let w: World;
  let count: string;
  let sumInd: string;
  let ratio: string;
  let breakdown: string;

  beforeAll(async () => {
    db = openDb();
    w = await makeWorld(db);
    count = await makeIndicator(db, w, "interviews", { kind: "count" });
    sumInd = await makeIndicator(db, w, "travellers", { kind: "sum", field: "n" });
    ratio = await makeIndicator(db, w, "female_share", {
      kind: "ratio",
      numerator: { kind: "count", filter: { op: "eq", field: "sex", value: "f" } },
      denominator: { kind: "count" },
      scale: 100,
    });
    breakdown = await makeIndicator(db, w, "transport", { kind: "breakdown", field: "transport", multiple: true });
    await addObservations(db, w, [
      { day: "2026-03-02", district: w.districts.a1, site: w.sites.s1, state: "validated", data: { n: 10, sex: "f", transport: "bus taxi" } },
      { day: "2026-03-02", district: w.districts.a1, site: w.sites.s2, state: "provisional", data: { n: "5", sex: "m", transport: "bus" } },
      { day: "2026-03-03", district: w.districts.b1, site: w.sites.s3, state: "provisional", data: { n: 7, sex: "f" } },
      { day: "2026-03-09", district: w.districts.a1, site: w.sites.s1, state: "published", data: { n: 3, sex: "f", transport: ["air"] } },
      { day: "2026-03-09", district: w.districts.a1, state: "rejected", data: { n: 1000, sex: "m" } },
    ]);
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("builds every grain, level and state from configuration", async () => {
    const res = await refreshProject(db, w.projectId, { src: SRC });
    expect(res.rebuilt).toHaveLength(4);

    const day = await aggRows(db, count, sql`grain = 'day' AND unit_level = 'country'`);
    expect(day.map((r) => [r.period, r.state, r.value])).toEqual([
      ["2026-03-02", "provisional", 1],
      ["2026-03-02", "validated", 1],
      ["2026-03-03", "provisional", 1],
      ["2026-03-09", "published", 1],
    ]);

    const week = await aggRows(db, count, sql`grain = 'week' AND unit_level = 'country'`);
    expect(week.reduce((a, r) => a + r.value, 0)).toBe(4);
    expect([...new Set(week.map((r) => r.period))]).toEqual(["2026-03-02", "2026-03-09"]);
    const month = await aggRows(db, count, sql`grain = 'month' AND unit_level = 'country'`);
    expect(month.reduce((a, r) => a + r.value, 0)).toBe(4);
    expect(month[0]?.period).toBe("2026-03-01");

    const district = await aggRows(db, count, sql`grain = 'day' AND unit_level = 'district' AND unit_id = ${w.districts.a1}::uuid`);
    expect(district.reduce((a, r) => a + r.value, 0)).toBe(3);
    const region = await aggRows(db, count, sql`grain = 'month' AND unit_level = 'region' AND unit_id = ${w.regions.a}::uuid`);
    expect(region.reduce((a, r) => a + r.value, 0)).toBe(3);
    const site = await aggRows(db, count, sql`grain = 'month' AND unit_level = 'site' AND site_id = ${w.sites.s1}::uuid`);
    expect(site.reduce((a, r) => a + r.value, 0)).toBe(2);
  });

  it("sums numeric fields, reading numeric strings, and ignores rejected records", async () => {
    const r = await aggRows(db, sumInd, sql`grain = 'month' AND unit_level = 'country'`);
    expect(r.reduce((a, x) => a + x.value, 0)).toBe(25);
  });

  it("stores ratios as additive numerator and denominator", async () => {
    const r = await aggRows(db, ratio, sql`grain = 'month' AND unit_level = 'country'`);
    expect(r.reduce((a, x) => a + x.value, 0)).toBe(3);
    expect(r.reduce((a, x) => a + (x.denominator ?? 0), 0)).toBe(4);
  });

  it("breaks down multiple-choice answers with base and missing", async () => {
    const r = await aggRows(db, breakdown, sql`grain = 'month' AND unit_level = 'country'`);
    const by = (cat: string) => r.filter((x) => x.category === cat).reduce((a, x) => a + x.value, 0);
    expect(by("bus")).toBe(2);
    expect(by("taxi")).toBe(1);
    expect(by("air")).toBe(1);
    expect(by("__missing__")).toBe(1);
    expect(by("__base__")).toBe(3);
  });

  it("recomputes only changed days when a lot changes state", async () => {
    const before = await aggRows(db, count, sql`grain = 'day' AND unit_level = 'country' AND period_start = '2026-03-03'`);
    expect(before[0]?.state).toBe("provisional");
    await db.execute(sql`UPDATE analytics_feed_observations SET state = 'validated', updated_at = now() WHERE project_id = ${w.projectId}::uuid AND observed_on = '2026-03-03'`);
    const res = await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    expect(res.rebuilt).toHaveLength(0);
    expect(res.incremental).toHaveLength(4);
    expect(res.daysRecomputed).toBe(4); // one day x four indicators
    const after = await aggRows(db, count, sql`grain = 'week' AND unit_level = 'country' AND period_start = '2026-03-02'`);
    expect(after.filter((r) => r.state === "validated").reduce((a, r) => a + r.value, 0)).toBe(2);
    expect(after.filter((r) => r.state === "provisional").reduce((a, r) => a + r.value, 0)).toBe(1);
  });

  it("picks up new records and does nothing when nothing changed", async () => {
    await addObservations(db, w, [{ day: "2026-04-01", district: w.districts.b2, state: "ingested", data: { n: 2 } }]);
    const r1 = await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    expect(r1.daysRecomputed).toBeGreaterThan(0);
    const month = await aggRows(db, count, sql`grain = 'month' AND unit_level = 'country' AND period_start = '2026-04-01'`);
    expect(month).toHaveLength(1);
    // Second run: the watermark moved past every record (overlap disabled).
    const r2 = await refreshProject(db, w.projectId, { src: SRC, overlapMinutes: 0 });
    expect(r2.daysRecomputed).toBe(0);
    const [run] = (await db.execute(sql`SELECT computed_at >= changed_at AS ok FROM indicator_runs WHERE indicator_id = ${count}::uuid`)).rows as { ok: boolean }[];
    expect(run!.ok).toBe(true);
  });

  it("matches a full rebuild exactly (incremental == reconcile)", async () => {
    const snapshot = async () => (await aggRows(db, count)).map((r) => JSON.stringify(r)).join("\n");
    const incremental = await snapshot();
    await rebuildProject(db, w.projectId, { src: SRC });
    expect(await snapshot()).toBe(incremental);
  });

  it("rebuilds an indicator whose definition changed", async () => {
    await db.execute(sql`UPDATE indicators SET definition = ${JSON.stringify({ kind: "count", filter: { op: "eq", field: "sex", value: "f" } })}::jsonb, version = version + 1, rebuild_pending = true WHERE id = ${count}::uuid`);
    const res = await refreshProject(db, w.projectId, { src: SRC });
    expect(res.rebuilt).toEqual([count]);
    const r = await aggRows(db, count, sql`grain = 'month' AND unit_level = 'country' AND period_start = '2026-03-01'`);
    expect(r.reduce((a, x) => a + x.value, 0)).toBe(3);
  });

  it("filters on arbitrary fields with compound conditions", async () => {
    const id = await makeIndicator(db, w, "big_groups", {
      kind: "count",
      filter: { op: "and", conditions: [{ op: "gte", field: "n", value: 5 }, { op: "not", condition: { op: "eq", field: "sex", value: "m" } }] },
    });
    await refreshProject(db, w.projectId, { src: SRC });
    const r = await aggRows(db, id, sql`grain = 'month' AND unit_level = 'country' AND period_start = '2026-03-01'`);
    expect(r.reduce((a, x) => a + x.value, 0)).toBe(2);
  });

  it("scopes an indicator to one form", async () => {
    const id = await makeIndicator(db, w, "other_form", { kind: "count" }, { formKey: "other" });
    await addObservations(db, w, [{ day: "2026-03-05", district: w.districts.a2, form: "other", data: {} }]);
    await refreshProject(db, w.projectId, { src: SRC });
    const r = await aggRows(db, id, sql`grain = 'month' AND unit_level = 'country'`);
    expect(r.reduce((a, x) => a + x.value, 0)).toBe(1);
  });
  it("weights a breakdown by the head count of a group record, and sums a head count kept in several fields", async () => {
    // One record per observed group, as in a flow monitoring register: the people are in several count questions.
    const people = await makeIndicator(db, w, "group_people", { kind: "sum", field: "men", plus: ["women", "boys"] });
    const byMode = await makeIndicator(db, w, "group_mode", { kind: "breakdown", field: "mode", weight: "size" });
    const share = await makeIndicator(db, w, "group_female_share", {
      kind: "ratio",
      numerator: { kind: "sum", field: "women" },
      denominator: { kind: "sum", field: "men", plus: ["women", "boys"] },
      scale: 100,
    });
    await addObservations(db, w, [
      { day: "2026-05-04", district: w.districts.a1, site: w.sites.s1, state: "validated", data: { men: 12, women: 8, boys: "5", size: 25, mode: "bus" } },
      { day: "2026-05-04", district: w.districts.a1, site: w.sites.s1, state: "validated", data: { men: 1, size: 1, mode: "foot" } },
      // No size: the record is in the category but adds nobody.
      { day: "2026-05-04", district: w.districts.a1, site: w.sites.s1, state: "validated", data: { women: 2, mode: "bus" } },
      // No count question filled: left out of the sum, as a record without the field of a single-field sum.
      { day: "2026-05-04", district: w.districts.a1, site: w.sites.s1, state: "validated", data: { size: 4, mode: "bus" } },
    ]);
    await refreshProject(db, w.projectId, { src: SRC });
    const day = sql`grain = 'day' AND unit_level = 'country' AND period_start = '2026-05-04'`;

    const sum = await aggRows(db, people, day);
    expect(sum.map((r) => [r.value, r.n_records])).toEqual([[28, 3]]);

    const modes = await aggRows(db, byMode, day);
    const of = (category: string) => modes.find((r) => r.category === category);
    expect(of("bus")?.value).toBe(29);
    expect(of("foot")?.value).toBe(1);
    expect(of("__base__")?.value).toBe(30);
    // The minimal cell size still reads the number of records, not of people.
    expect(of("bus")?.n_records).toBe(3);
    expect(of("foot")?.n_records).toBe(1);

    const ratio = await aggRows(db, share, day);
    expect(ratio.map((r) => [r.value, r.denominator])).toEqual([[10, 28]]);
  });
});
