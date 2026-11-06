import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@mdp/db";
import { refreshProject } from "../src/compute";
import { findIndicator } from "../src/indicators";
import { readSeries, resolveFilters } from "../src/read";
import { mapChoropleth } from "../src/contract";
import { aggRows, closeDb, countryId, describeDb, makeIndicator, makeProject, makeUser, openDb, type World } from "./helpers";

/** The production bindings (migration 0045): analytics views over submissions, forms, geography and datasets. */
describeDb("production views over the ingestion and workflow tables (0045)", () => {
  let db: Db;
  let cid: string;
  let projectId: string;
  const u = { region: randomUUID(), district: randomUUID(), commune: randomUUID() };
  const siteId = randomUUID();
  const formId = randomUUID();
  const datasetId = randomUUID();
  const subs: string[] = [];

  async function submission(day: string, opts: { unit?: string | null; level?: string | null; site?: string | null; payload?: object; status?: string } = {}): Promise<string> {
    const id = randomUUID();
    subs.push(id);
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, unit_id, unit_level, site_id, normalisation_status, subject_count)
      VALUES (${id}::uuid, ${randomUUID()}::uuid, ${cid}::uuid, ${projectId}::uuid, ${formId}::uuid, ${day + "T09:00:00Z"}::timestamptz, 'webhook', ${JSON.stringify(opts.payload ?? { n: 2 })}::jsonb, 'x',
        ${day}::date, ${opts.unit === undefined ? u.commune : opts.unit}::uuid, ${opts.level === undefined ? "commune" : opts.level}, ${opts.site === undefined ? siteId : opts.site}::uuid, ${opts.status ?? "ok"}, 3)`);
    return id;
  }

  beforeAll(async () => {
    db = openDb();
    cid = await countryId(db);
    projectId = await makeProject(db, cid);
    const unit = (id: string, level: string, parent: string | null, name: string, code: string) =>
      db.execute(sql`INSERT INTO admin_units (id, country_id, level, parent_id, name, name_key, national_code) VALUES (${id}::uuid, ${cid}::uuid, ${level}, ${parent}::uuid, ${name}, ${name.toLowerCase()}, ${code})`);
    await unit(u.region, "region", null, "Boeny", "R1");
    await unit(u.district, "district", u.region, "Mahajanga I", "D1");
    await unit(u.commune, "commune", u.district, "Mahajanga Ville", "C1");
    await db.execute(sql`INSERT INTO sites (id, country_id, code, name, name_key, type, latitude, longitude, unit_id) VALUES (${siteId}::uuid, ${cid}::uuid, ${"S-" + siteId.slice(0, 6)}, 'Port', 'port', 'point_of_entry', -15.7, 46.3, ${u.commune}::uuid)`);
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${formId}::uuid, ${cid}::uuid, ${"asset" + formId.slice(0, 8)}, 'FMR', ${projectId}::uuid)`);
    await db.execute(sql`INSERT INTO datasets (id, country_id, project_id, code, name, state) VALUES (${datasetId}::uuid, ${cid}::uuid, ${projectId}::uuid, 'LOT-1', 'Lot 1', 'validated')`);
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("derives the geography chain, the lot state and the form key; hides unusable records", async () => {
    const inLot = await submission("2026-03-02");
    const free = await submission("2026-03-03");
    await submission("2026-03-03", { unit: null, level: null, site: null }); // quarantined: place unknown, still counted nationally
    await submission("2026-03-04", { status: "error" }); // normalisation failed: not usable
    await db.execute(sql`INSERT INTO dataset_submissions (dataset_id, submission_id) VALUES (${datasetId}::uuid, ${inLot}::uuid)`);

    const r = (await db.execute(sql`SELECT id, form_key, region_id, district_id, commune_id, site_id, state, observed_on::text AS day, data FROM analytics_observations WHERE project_id = ${projectId}::uuid ORDER BY observed_on, id`)).rows as Record<string, unknown>[];
    expect(r).toHaveLength(3);
    const a = r.find((x) => x.id === inLot)!;
    expect(a).toMatchObject({ region_id: u.region, district_id: u.district, commune_id: u.commune, site_id: siteId, state: "validated", day: "2026-03-02" });
    expect(String(a.form_key)).toMatch(/^asset/);
    expect(a.data).toMatchObject({ n: 2, _subject_count: 3 });
    expect(r.find((x) => x.id === free)).toMatchObject({ state: "ingested" });
    expect(r.find((x) => x.region_id === null)).toBeTruthy();

    const units = (await db.execute(sql`SELECT code, level FROM analytics_units WHERE id = ${u.district}::uuid`)).rows[0];
    expect(units).toEqual({ code: "D1", level: "district" });
    const sites = (await db.execute(sql`SELECT lon, lat, admin_unit_id, status FROM analytics_sites WHERE id = ${siteId}::uuid`)).rows[0];
    expect(sites).toEqual({ lon: 46.3, lat: -15.7, admin_unit_id: u.commune, status: "active" });
  });

  it("aggregates from the real tables and follows a change of lot state incrementally", async () => {
    const id = await makeIndicator(db, { countryId: cid, projectId } as World, "subjects", { kind: "sum", field: "_subject_count" });
    await refreshProject(db, projectId);
    const country = await aggRows(db, id, sql`grain = 'month' AND unit_level = 'country'`);
    expect(country.map((x) => [x.state, x.value])).toEqual([["ingested", 6], ["validated", 3]]);
    const district = await aggRows(db, id, sql`grain = 'month' AND unit_level = 'district'`);
    expect(district.reduce((a, x) => a + x.value, 0)).toBe(6);
    const region = await aggRows(db, id, sql`grain = 'day' AND unit_level = 'region' AND period_start = '2026-03-02'`);
    expect(region[0]).toMatchObject({ unit_id: u.region, state: "validated", value: 3 });

    // The lot is sent back to review: the validation moved updated_at of its records through state_changed_at.
    await db.execute(sql`UPDATE datasets SET state = 'under_review', state_changed_at = now() WHERE id = ${datasetId}::uuid`);
    const res = await refreshProject(db, projectId, { overlapMinutes: 0 });
    expect(res.incremental).toHaveLength(1);
    const after = await aggRows(db, id, sql`grain = 'day' AND unit_level = 'country' AND period_start = '2026-03-02'`);
    expect(after.map((x) => x.state)).toEqual(["under_review"]);
  });

  it("serves the map and series from the production views", async () => {
    const ind = (await findIndicator(db, (await db.execute(sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND code = 'subjects'`)).rows[0]!.id as string))!;
    const user = await makeUser(db, cid, [{ role: "country_analyst", projectId }]);
    const c = { db, user, countryId: cid, locale: "fr" as const, today: "2026-03-20" };
    const s = await readSeries(c, ind, resolveFilters({}, "day", "2026-03-20"));
    expect(s.data.points.reduce((a, p) => a + (p.value ?? 0), 0)).toBe(9);
    const ch = await mapChoropleth(c, ind, resolveFilters({}, "month", "2026-03-20"), "2026-03-10", "month", "district");
    expect(ch.items.find((i) => i.unitCode === "D1")).toMatchObject({ value: 6 });
  });

  it("recomputes the day a record left at once, not only at the nightly reconcile (0087)", async () => {
    const id = (await db.execute(sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND code = 'subjects'`)).rows[0]!.id as string;
    const moved = subs[1]!; // 2026-03-03, outside any lot
    const countryDay = async (day: string) =>
      (await aggRows(db, id, sql`grain = 'day' AND unit_level = 'country' AND period_start = ${day}::date`)).reduce((a, x) => a + x.value, 0);
    await refreshProject(db, projectId, { overlapMinutes: 0 });
    expect(await countryDay("2026-03-03")).toBe(6);

    // A reprocessing corrects the event date: the record leaves 03-03 for 03-05.
    await db.execute(sql`UPDATE submissions SET event_date = '2026-03-05', normalised_at = now() WHERE id = ${moved}::uuid`);
    const left = (await db.execute(sql`SELECT day::text AS day FROM analytics_moved_days WHERE project_id = ${projectId}::uuid`)).rows;
    expect(left).toEqual([{ day: "2026-03-03" }]);
    await refreshProject(db, projectId, { overlapMinutes: 0 });
    expect(await countryDay("2026-03-03")).toBe(3);
    expect(await countryDay("2026-03-05")).toBe(3);
    const month = await aggRows(db, id, sql`grain = 'month' AND unit_level = 'country'`);
    expect(month.reduce((a, x) => a + x.value, 0)).toBe(9);

    // The same record stops being usable (normalisation error, normalised_at untouched): its day is emptied too.
    await db.execute(sql`UPDATE submissions SET normalisation_status = 'error' WHERE id = ${moved}::uuid`);
    await refreshProject(db, projectId, { overlapMinutes: 0 });
    expect(await countryDay("2026-03-05")).toBe(0);

    // A change that keeps the day writes nothing.
    const before = (await db.execute(sql`SELECT count(*)::int AS n FROM analytics_moved_days WHERE project_id = ${projectId}::uuid`)).rows[0]!.n;
    await db.execute(sql`UPDATE submissions SET event_date = event_date, site_id = site_id WHERE id = ${subs[0]}::uuid`);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM analytics_moved_days WHERE project_id = ${projectId}::uuid`)).rows[0]!.n).toBe(before);
  });
});
