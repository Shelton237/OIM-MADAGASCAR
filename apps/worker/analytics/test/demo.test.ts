import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db, RequestContext, SessionUser } from "@mdp/db";
import { demoDashboard } from "../../../../packages/db/scripts/demo/config";
import { resetDemo, seedDemo, type SeedSummary } from "../../../../packages/db/scripts/demo/seed";
import { MIGRATIONS_DIR, migrateUp } from "../../../../packages/db/src/migrate";
import { listAlerts } from "../src/alerts";
import { rebuildProject } from "../src/compute";
import { contractQuerySchema, filtersOf, mapSymbols, mapTimeline, runQuery, siteProfile, siteSummary, surveyQuestions, type ContractContext } from "../src/contract";
import { getDashboard, listDashboards, resetDashboard } from "../src/dashboards";
import { evaluateProject } from "../src/evaluate";
import { findIndicator } from "../src/indicators";
import { readChoropleth, resolveFilters } from "../src/read";
import { rows } from "../src/source";
import { closeDb, countryId, describeDb, makeUser, openDb, TEST_URL } from "./helpers";

/** Fresh schema (same migrations as the global setup): the seed reuses units that already exist by name, so other test files must not leave any behind. */
async function freshSchema(url: string): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await admin.end();
  }
  const dir = mkdtempSync(join(tmpdir(), "mdp-demo-mig-"));
  try {
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      const n = Number(f.slice(0, 4));
      if ((n >= 1 && n <= 23) || (n >= 40 && n <= 59)) cpSync(join(MIGRATIONS_DIR, f), join(dir, f));
    }
    await migrateUp(url, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The demonstration data set (packages/db/scripts/demo): seeds a test database, computes the aggregates and checks, through
 * the services the API routes call, the figures of docs/design/mockups/dashboard.png. Also proves the reset and the idempotence.
 */
describeDb("demonstration data set reproduces the dashboard capture", () => {
  let db: Db;
  let client: pg.Client;
  let seed: SeedSummary;
  let cid: string;
  let analyst: SessionUser;
  let manager: SessionUser;
  let c: ContractContext;
  const RANGE = { from: "2026-03-02", to: "2026-06-02" };
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.7", requestId: "req-demo" });
  const q = (extra: Record<string, unknown> = {}) => contractQuerySchema.parse({ projectId: seed.projectId, ...RANGE, ...extra });
  const ind = async (code: string) => {
    const [r] = await rows<{ id: string }>(db, sql`SELECT id FROM indicators WHERE project_id = ${seed.projectId}::uuid AND code = ${code}`);
    return (await findIndicator(db, r!.id))!;
  };
  const run = async (code: string, extra: Record<string, unknown> = {}, groupBy?: "none" | "time" | "site" | "adminUnit" | "field", compareDays?: number) =>
    runQuery(c, await ind(code), filtersOf(q(extra), "2026-06-02"), groupBy, "district", compareDays);
  const counts = async () => {
    const [r] = await rows<Record<string, string>>(
      db,
      sql`SELECT (SELECT count(*) FROM admin_units)::text AS units, (SELECT count(*) FROM sites)::text AS sites, (SELECT count(*) FROM forms)::text AS forms,
                 (SELECT count(*) FROM submissions)::text AS submissions, (SELECT count(*) FROM datasets)::text AS datasets`,
    );
    return r!;
  };
  let before: Record<string, string>;

  beforeAll(async () => {
    await freshSchema(TEST_URL as string);
    db = openDb();
    client = new pg.Client({ connectionString: TEST_URL });
    await client.connect();
    cid = await countryId(db);
    before = await counts();
    seed = await seedDemo(client);
    await rebuildProject(db, seed.projectId);
    analyst = await makeUser(db, cid, [{ role: "country_analyst", projectId: seed.projectId }]);
    manager = await makeUser(db, cid, [{ role: "project_manager", projectId: seed.projectId }]);
    c = { db, today: "2026-06-02", countryId: cid, user: analyst, locale: "fr" };
  });
  afterAll(async () => {
    await resetDemo(client).catch(() => undefined);
    await client.end();
    await closeDb(db);
  });

  it("key figures: observed travellers, interviews, entries with the 7-day change, exits, active points, open alerts", async () => {
    expect(seed.expected).toMatchObject({ observed: 34546, entries: 24006, exits: 10540, interviews: 2709, women: 1157 });
    expect((await run("observed", {}, "none")).value).toBe(34546);
    expect((await run("interviews", {}, "none")).value).toBe(2709);
    const entries = await run("entries", {}, "none", 7);
    expect(entries.value).toBe(24006);
    expect(entries.deltaPct).toBeGreaterThan(-2.5);
    expect(entries.deltaPct).toBeLessThan(-1.5);
    expect((await run("exits", {}, "none")).value).toBe(10540);
    expect((await run("active_points", {}, "none")).value).toBe(4);
    expect((await run("open_alerts", {}, "none")).value).toBe(2);
    const last = { from: "2026-06-02", to: "2026-06-02" };
    expect((await run("observed", last, "none")).value).toBe(410);
    expect((await run("entries", last, "none")).value).toBe(269);
    expect((await run("exits", last, "none")).value).toBe(141);
    // The key figure of the capture is the cumulative value; the provisional share and the data time accompany every answer.
    const r = await run("observed", {}, "none");
    expect(r.asOf).not.toBeNull();
    expect(r.provisionalShare).toBeGreaterThan(0);
    expect(r.provisionalShare).toBeLessThan(1);
    expect(Object.keys(r.stateBreakdown).sort()).toEqual(["provisional", "published", "under_review", "validated"]);
  });

  it("data quality block: completeness 97.8 %, timeliness 91.2 %, 14 duplicates, 11 unresolved places", async () => {
    expect((await run("completeness", {}, "none")).value).toBeCloseTo(97.8, 1);
    expect((await run("timeliness", {}, "none")).value).toBeCloseTo(91.2, 1);
    expect((await run("duplicates", {}, "none")).value).toBe(14);
    expect((await run("unresolved_locations", {}, "none")).value).toBe(11);
    const open = await client.query("SELECT count(*)::int AS n FROM location_quarantine WHERE status = 'open' AND $1::uuid = ANY(project_ids)", [seed.projectId]);
    expect(open.rows[0].n).toBe(3);
  });

  const shares = (r: Awaited<ReturnType<typeof run>>) => Object.fromEntries((r.rows ?? []).map((x) => [String(x.key), x.share]));

  it("breakdowns: origin regions, direction, demographic profile, transport", async () => {
    expect(shares(await run("origin_regions", {}, "field"))).toEqual({ boeny: 55, analamanga: 30, diana: 7, melaky: 3, other_regions: 3, other_countries: 2 });
    expect(shares(await run("interview_direction", {}, "field"))).toEqual({ entry: 69, exit: 31 });
    expect(shares(await run("sex", {}, "field"))).toEqual({ male: 57, female: 43 });
    expect(shares(await run("transport_modes", {}, "field"))).toEqual({ bus: 45, boat: 35, plane: 11, moto: 9 });
    const demo = await run("age_sex", {}, "field");
    expect(Object.fromEntries((demo.rows ?? []).map((x) => [String(x.key), x.value]))).toEqual({ female_15_30: 276, male_15_30: 324, female_30_plus: 881, male_30_plus: 1228 });
    const flows = await run("flow_direction", { step: "day" }, "time");
    expect(flows.series?.map((s) => s.key).sort()).toEqual(["entry", "exit"]);
    expect(flows.series?.[0]?.points).toHaveLength(93);
  });

  it("map: origin choropleth by region, volumes by site, timeline, monitoring point profile, survey", async () => {
    const entries = await ind("entries");
    const f = resolveFilters({ from: RANGE.from, to: RANGE.to }, "day", "2026-06-02");
    const regions = await readChoropleth(c, entries, f, { level: "region", countryId: cid });
    const byName = Object.fromEntries(regions.data.items.map((i) => [i.name, i.value]));
    expect(byName).toMatchObject({ Boeny: 13203, Analamanga: 7202, Diana: 1681, Melaky: 721, "Autres pays": 480 });
    expect(regions.data.items.reduce((a, i) => a + (i.value ?? 0), 0)).toBe(24006);
    expect(regions.data.items.filter((i) => i.unitCode?.startsWith("MG-"))).toHaveLength(23);
    const districts = await readChoropleth(c, entries, f, { level: "district", countryId: cid });
    expect(districts.data.items.find((i) => i.unitCode === "MG-MAHAJANGA-I")?.value).toBeGreaterThan(0);

    const observed = await ind("observed");
    const sym = await mapSymbols(c, observed, { ...f, from: null, to: null }, "2026-04-15", "month");
    expect(sym.items.length).toBe(4);
    const whole = await readChoropleth(c, observed, f, { level: "region", countryId: cid });
    expect(whole.data.items.reduce((a, i) => a + (i.value ?? 0), 0)).toBe(34546);

    const timeline = await mapTimeline(c, entries, f);
    expect(timeline.valueByPeriod).toHaveLength(93);
    expect(timeline.valueByPeriod.at(-1)).toMatchObject({ date: "2026-06-02", value: 269 });
    expect(await siteSummary(c, seed.projectId)).toEqual({ zone: "Mahajanga · Boeny", activeSites: 4 });

    const [air] = await rows<{ id: string }>(db, sql`SELECT id FROM sites WHERE code = 'DEMO-MGJ-AEROPORT'`);
    const profile = await siteProfile(c, seed.projectId, air!.id, f);
    expect(profile.directionShare).not.toBeNull();
    expect(profile.femaleShareByAgeBand).toHaveLength(2);
    expect(profile.transportModes.map((t) => t.key)).toEqual(["plane"]);
    const survey = await surveyQuestions(c, seed.projectId, "demo_fms", f);
    expect(survey).toHaveLength(14);
    expect(survey.find((x) => x.questionKey === "uses_bednet")?.yesShare).toBeCloseTo(83, 0);
  });

  it("alerts: two open alerts, one critical; scripted alerts are not resolved by the live evaluation", async () => {
    const list = await listAlerts(db, analyst, { projectId: seed.projectId, status: "active", limit: 50, offset: 0 });
    expect(list.counts).toMatchObject({ open: 2, critical: 1 });
    expect(list.items.map((a) => a.severity).sort()).toEqual(["critical", "warning"]);
    expect(list.items.every((a) => a.thresholdName.length > 0 && a.targetName)).toBe(true);
    const evaluated = await evaluateProject(db, seed.projectId);
    expect(evaluated).toMatchObject({ thresholds: 0, resolved: 0 });
    const after = await listAlerts(db, analyst, { projectId: seed.projectId, status: "active", limit: 50, offset: 0 });
    expect(after.counts.open).toBe(2);
    const thresholds = await rows<{ n: string }>(db, sql`SELECT count(*)::text AS n FROM thresholds WHERE project_id = ${seed.projectId}::uuid`);
    expect(Number(thresholds[0]!.n)).toBe(3);
  });

  it("lots in mixed states and the default dashboard composition (restored by reset)", async () => {
    const lots = await rows<{ state: string; n: string }>(db, sql`SELECT state, count(*)::text AS n FROM datasets WHERE project_id = ${seed.projectId}::uuid GROUP BY state`);
    expect(Object.fromEntries(lots.map((l) => [l.state, Number(l.n)]))).toEqual({ published: 8, validated: 2, under_review: 2, provisional: 2 });

    const list = await listDashboards(db, analyst, seed.projectId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ isDefault: true, name: "Tableau de bord" });
    const dash = await getDashboard(db, analyst, list[0]!.id);
    expect(dash.widgets.map((w) => w.type)).toEqual(demoDashboard().widgets.map((w) => w.type));
    expect(dash.filters).toEqual({ period: { kind: "range", from: "2026-03-02", to: "2026-06-02" } });
    expect(dash.widgets[2]).toMatchObject({ title: "Entrées", options: { favourable: "up", compareDays: 7 } });

    // Every data widget answers with the stored configuration (indicator id, grouping, local period override).
    for (const w of dash.widgets.filter((x) => x.indicatorId && x.type !== "map")) {
      const local = (w.filters.period as { from?: string; to?: string } | undefined) ?? RANGE;
      const [rec] = await rows<{ code: string }>(db, sql`SELECT code FROM indicators WHERE id = ${w.indicatorId!}::uuid`);
      const r = await run(rec!.code, { from: local.from, to: local.to, ...(w.step ? { step: w.step } : {}) }, w.groupBy, w.options.compareDays);
      expect(r.asOf, w.title).not.toBeNull();
      const hasData = r.value !== undefined ? r.value !== null : (r.series?.[0]?.points.length ?? 0) > 0;
      expect(hasData, w.title).toBe(true);
    }

    // Editing then resetting restores the demonstration composition, not the generic one (R-DB-7).
    const restored = await resetDashboard(db, ctx(manager), dash.id);
    expect(restored.widgets).toHaveLength(dash.widgets.length);
    expect(restored.widgets[0]).toMatchObject({ title: "Voyageurs observés" });
  });

  it("is idempotent, then resets without touching other data (audit references keep an archived shell)", async () => {
    const again = await seedDemo(client);
    expect(again.projectId).toBe(seed.projectId);
    expect(again.insertedSubmissions).toBe(false);
    await rebuildProject(db, seed.projectId);
    expect((await run("observed", {}, "none")).value).toBe(34546);
    expect(await rows(db, sql`SELECT 1 FROM dashboards WHERE project_id = ${seed.projectId}::uuid AND is_default`)).toHaveLength(1);

    // The dashboard reset above wrote an audit event that references the project: the shell is archived instead of deleted.
    const out = await resetDemo(client);
    expect(out).toMatchObject({ found: true, archivedProject: true, removedProject: false });
    expect(await counts()).toEqual(before);
    const [shell] = await rows<{ status: string }>(db, sql`SELECT status FROM projects WHERE id = ${seed.projectId}::uuid`);
    expect(shell?.status).toBe("archived");

    // A second cycle without any audit reference removes the project completely.
    const second = await seedDemo(client);
    expect(second.projectId).not.toBe(seed.projectId);
    expect((await counts()).submissions).toBe("37261");
    const gone = await resetDemo(client);
    expect(gone).toMatchObject({ found: true, removedProject: true });
    expect(await counts()).toEqual(before);
    expect(await resetDemo(client)).toMatchObject({ found: false });
  });
});
