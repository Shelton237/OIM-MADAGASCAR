import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@mdp/db";
import { refreshProject } from "../src/compute";
import { findIndicator } from "../src/indicators";
import { readSeries, resolveFilters } from "../src/read";
import { closeDb, countryId, describeDb, makeIndicator, makeProject, openDb, type World } from "./helpers";

/**
 * End of the collection chain on synthetic data: two projects, two rounds, several monitoring points. What the
 * ingestion stores for a project, a site and a day must come out of the aggregates for that project, that site and
 * the dates of that round only. A round is a period of the project (projects.settings.rounds): the screens pass its
 * dates as the period of the query.
 */
describeDb("stored submissions reach the figures of their project, site and round only", () => {
  let db: Db;
  let cid: string;
  const tag = randomUUID().slice(0, 6);
  const commune = randomUUID();
  const ROUND_1 = { from: "2026-03-02", to: "2026-03-31" };
  const ROUND_2 = { from: "2026-04-01", to: "2026-04-30" };
  const TODAY = "2026-05-15";
  const projects: { id: string; formId: string; indicatorId: string; sites: [string, string] }[] = [];

  async function submission(p: (typeof projects)[number], site: string | null, day: string, people: number, status = "ok"): Promise<void> {
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, unit_id, unit_level, site_id, normalisation_status, subject_count)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, ${cid}::uuid, ${p.id}::uuid, ${p.formId}::uuid, ${day + "T09:00:00Z"}::timestamptz, 'webhook', '{}'::jsonb, 'x',
        ${day}::date, ${site ? commune : null}::uuid, ${site ? "commune" : null}, ${site}::uuid, ${status}, ${people})`);
  }

  async function total(p: (typeof projects)[number], filters: Parameters<typeof resolveFilters>[0]): Promise<number> {
    const ind = (await findIndicator(db, p.indicatorId))!;
    const s = await readSeries({ db, today: TODAY }, ind, resolveFilters(filters, "day", TODAY));
    return s.data.points.reduce((a, pt) => a + (pt.value ?? 0), 0);
  }

  beforeAll(async () => {
    db = openDb();
    cid = await countryId(db);
    const region = randomUUID();
    const district = randomUUID();
    const unit = (id: string, level: string, parent: string | null, name: string) =>
      db.execute(sql`INSERT INTO admin_units (id, country_id, level, parent_id, name, name_key, national_code) VALUES (${id}::uuid, ${cid}::uuid, ${level}, ${parent}::uuid, ${name}, ${name.toLowerCase()}, ${name})`);
    await unit(region, "region", null, `R-${tag}`);
    await unit(district, "district", region, `D-${tag}`);
    await unit(commune, "commune", district, `C-${tag}`);
    for (const n of [1, 2]) {
      const id = await makeProject(db, cid);
      const formId = randomUUID();
      const sites: [string, string] = [randomUUID(), randomUUID()];
      await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${formId}::uuid, ${cid}::uuid, ${`chain-${tag}-${n}`}, ${`Form ${n}`}, ${id}::uuid)`);
      for (const [i, site] of sites.entries()) {
        const code = `S-${tag}-${n}${i}`;
        await db.execute(sql`INSERT INTO sites (id, country_id, code, name, name_key, type, latitude, longitude, unit_id) VALUES (${site}::uuid, ${cid}::uuid, ${code}, ${code}, ${code.toLowerCase()}, 'point_of_entry', -15.7, 46.3, ${commune}::uuid)`);
      }
      const indicatorId = await makeIndicator(db, { countryId: cid, projectId: id } as World, "people", { kind: "sum", field: "_subject_count" });
      projects.push({ id, formId, indicatorId, sites });
    }
    const [a, b] = projects as [(typeof projects)[number], (typeof projects)[number]];
    // Project A: round 1 = 10 + 20 on two points, round 2 = 40 on the first point, 5 without a known place.
    await submission(a, a.sites[0], "2026-03-02", 10);
    await submission(a, a.sites[1], "2026-03-31", 20);
    await submission(a, a.sites[0], "2026-04-01", 40);
    await submission(a, null, "2026-04-15", 5);
    await submission(a, a.sites[0], "2026-04-16", 1000, "error"); // normalisation failed: never counted
    // Project B: other figures on the same days, so that a leak between projects would show.
    await submission(b, b.sites[0], "2026-03-02", 700);
    await submission(b, b.sites[1], "2026-04-01", 900);
    for (const p of projects) await refreshProject(db, p.id);
  });
  afterAll(async () => {
    await closeDb(db);
  });

  it("keeps the figures of two projects apart", async () => {
    const [a, b] = projects as [(typeof projects)[number], (typeof projects)[number]];
    expect(await total(a, { from: ROUND_1.from, to: ROUND_2.to })).toBe(75);
    expect(await total(b, { from: ROUND_1.from, to: ROUND_2.to })).toBe(1600);
  });

  it("limits the figures to the dates of the round, first and last day included", async () => {
    const [a, b] = projects as [(typeof projects)[number], (typeof projects)[number]];
    expect(await total(a, ROUND_1)).toBe(30);
    expect(await total(a, ROUND_2)).toBe(45);
    expect(await total(b, ROUND_1)).toBe(700);
    expect(await total(b, ROUND_2)).toBe(900);
  });

  it("limits the figures to one monitoring point, and leaves a record without a known place out of every point", async () => {
    const [a] = projects as [(typeof projects)[number]];
    expect(await total(a, { ...ROUND_1, siteId: a.sites[0] })).toBe(10);
    expect(await total(a, { ...ROUND_1, siteId: a.sites[1] })).toBe(20);
    expect(await total(a, { ...ROUND_2, siteId: a.sites[0] })).toBe(40);
    expect(await total(a, { ...ROUND_2, siteId: a.sites[1] })).toBe(0);
  });

  it("follows a late arrival into its own round without touching the other one", async () => {
    const [a] = projects as [(typeof projects)[number]];
    await submission(a, a.sites[1], "2026-03-15", 7);
    await refreshProject(db, a.id);
    expect(await total(a, ROUND_1)).toBe(37);
    expect(await total(a, ROUND_2)).toBe(45);
  });
});
