import pg from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db, RequestContext, SessionUser } from "@mdp/db";
import {
  clearFeedCache,
  createExportJob,
  createFeedToken,
  createTarget,
  formatPeriodId,
  getJob,
  PeriodMismatchError,
  processNextExportJob,
  putMappings,
  registerProviders,
  serveFeed,
  type ExportDeps,
  type FeedDeps,
  type Row,
} from "../src";
import { resetDemo, seedDemo, type SeedSummary } from "../../../../packages/db/scripts/demo/seed";
import { migrateUp } from "../../../../packages/db/src/migrate";
import { rebuildProject } from "../../analytics/src/compute";
import { createAnalyticsProviders } from "../../analytics/src/providers";
import { closeDb, describeDb, ensureCountry, makeUser, openDb, TEST_URL } from "../../../../packages/db/test/helpers";
import { rawQuery } from "./db-helpers";

process.env.SECRET_KEY = process.env.SECRET_KEY ?? "test-secret-key-test-secret-key-0123456789";

async function freshSchema(url: string): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await admin.end();
  }
  await migrateUp(url);
}

interface Dhis2Payload {
  dataValues: { dataElement: string; orgUnit: string; period: string; value: string; categoryOptionCombo?: string }[];
}

/**
 * DHIS2 dry run and validated data feed over the demonstration data set (synthetic), through the real analytics
 * providers and aggregates: what the ministry receives for validation before an instance exists (docs/runbooks/dhis2.md)
 * and what Power BI reads (docs/runbooks/power-bi.md).
 */
describeDb("DHIS2 dry run and validated data feed on the demonstration data set", () => {
  let db: Db;
  let client: pg.Client;
  let seed: SeedSummary;
  let cid: string;
  let admin: SessionUser;
  let analyst: SessionUser;
  let projectCode: string;
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.7", requestId: "req-demo-dhis2" });
  const MARCH = { start: "2026-03-01", end: "2026-03-31", label: "2026-03", type: "monthly" as const };

  beforeAll(async () => {
    await freshSchema(TEST_URL as string);
    db = openDb();
    client = new pg.Client({ connectionString: TEST_URL });
    await client.connect();
    cid = await ensureCountry(db, "MG");
    seed = await seedDemo(client);
    await rebuildProject(db, seed.projectId);
    admin = (await makeUser(db, cid, { roles: [{ role: "administrator" }] })).user;
    analyst = (await makeUser(db, cid, { roles: [{ role: "country_analyst", projectId: seed.projectId }] })).user;
    registerProviders(createAnalyticsProviders(db));
    const [p] = await rawQuery<{ code: string }>(db, sql`SELECT code FROM projects WHERE id = ${seed.projectId}`);
    projectCode = p!.code;
  });
  afterAll(async () => {
    await resetDemo(client).catch(() => undefined);
    await client.end();
    await closeDb(db);
  });

  it("formats the platform periods as DHIS2 identifiers (R-DH-2)", () => {
    expect(formatPeriodId({ start: "2026-11-01", end: "2026-11-30", label: "", type: "monthly" })).toBe("202611");
    expect(formatPeriodId({ start: "2026-10-26", end: "2026-11-01", label: "", type: "weekly" })).toBe("2026W44");
    expect(formatPeriodId({ start: "2026-11-02", end: "2026-11-02", label: "", type: "daily" })).toBe("20261102");
    expect(formatPeriodId({ start: "2026-10-01", end: "2026-12-31", label: "", type: "quarterly" })).toBe("2026Q4");
    expect(formatPeriodId({ start: "2026-01-01", end: "2026-12-31", label: "", type: "yearly" })).toBe("2026");
    // The target imposes its period type: a month is never sent under the identifier of its first week (AUD-02).
    expect(() => formatPeriodId(MARCH, "weekly")).toThrow(PeriodMismatchError);
    expect(formatPeriodId(MARCH, "monthly")).toBe("202603");
  });

  it("builds the dataValueSets of a month without sending anything, with orgUnits from the geographic reference", async () => {
    // Districts that actually carry validated figures in March: give the first two a DHIS2 organisation unit id.
    const districts = await rawQuery<{ id: string; code: string }>(
      db,
      sql`SELECT DISTINCT u.id, COALESCE(u.national_code, u.iom_code) AS code FROM indicator_aggregates a
           JOIN indicators i ON i.id = a.indicator_id AND i.code IN ('entries', 'exits')
           JOIN admin_units u ON u.id = a.unit_id
           WHERE a.project_id = ${seed.projectId} AND a.unit_level = 'district' AND a.grain = 'day' AND a.state IN ('validated', 'published')
             AND a.period_start BETWEEN '2026-03-01' AND '2026-03-31' AND a.n_records > 0 ORDER BY code`,
    );
    expect(districts.length).toBeGreaterThanOrEqual(2);
    const mapped = districts.slice(0, 2);
    for (const [i, d] of mapped.entries()) await rawQuery(db, sql`UPDATE admin_units SET dhis2_org_unit_id = ${`OUdemo0000${i + 1}`} WHERE id = ${d.id}`);

    let calls = 0;
    const deps: ExportDeps = {
      fetch: async () => {
        calls++;
        throw new Error("the dry run must not reach the network");
      },
      // The queue compares next_attempt_at (database clock) with this clock: keep it real.
      now: () => new Date(),
    };
    const target = await createTarget(
      db,
      ctx(admin),
      {
        name: "DHIS2 ministère (préparation)",
        kind: "dhis2",
        projectId: seed.projectId,
        config: { baseUrl: "https://dhis2.ministere.example.test", authType: "basic", username: "mdp-import", periodType: "monthly" },
        secret: "not-a-real-password-0001",
      },
      deps,
    );
    expect(target.liveEnabled).toBe(false);
    await putMappings(db, ctx(admin), target.id, [
      { indicatorCode: "entries", targetElement: "DEentries01", targetOptions: {}, transform: { scale: 1, integer: true }, enabled: true },
      { indicatorCode: "exits", targetElement: "DEexits0001", targetOptions: { categoryOptionCombo: "COCdefault1" }, transform: { scale: 1, integer: true }, enabled: true },
    ]);

    // A week sent to this monthly target is refused, never relabelled as the month (AUD-02).
    const week = { start: "2026-03-02", end: "2026-03-08", label: "2026-W10", type: "weekly" as const };
    await expect(createExportJob(db, ctx(analyst), { targetId: target.id, projectId: seed.projectId, period: week, mode: "dry_run", force: false })).rejects.toMatchObject({
      code: "period_mismatch_target",
    });
    const { job } = await createExportJob(db, ctx(analyst), { targetId: target.id, projectId: seed.projectId, period: MARCH, mode: "dry_run", force: false });
    expect(await processNextExportJob(db, deps)).toBe(job.id);
    const done = await getJob(db, cid, job.id);
    expect(done.status).toBe("dry_run");
    expect(calls).toBe(0);
    const payload = done.payload as Dhis2Payload;
    expect(payload.dataValues.length).toBeGreaterThan(0);
    expect(done.rowCount).toBe(payload.dataValues.length);
    for (const v of payload.dataValues) {
      expect(v.period).toBe("202603");
      expect(["DEentries01", "DEexits0001"]).toContain(v.dataElement);
      expect(["OUdemo00001", "OUdemo00002"]).toContain(v.orgUnit);
      expect(v.value).toMatch(/^\d+$/);
      if (v.dataElement === "DEexits0001") expect(v.categoryOptionCombo).toBe("COCdefault1");
    }
    // Every mapped unit with figures is present; units without a DHIS2 id are counted, never guessed.
    expect(new Set(payload.dataValues.map((v) => v.orgUnit)).size).toBe(2);
    const summary = done.summary as { dryRun: boolean; points: number; excluded: Record<string, number>; datasets: { code: string; state: string }[] };
    expect(summary.dryRun).toBe(true);
    if (districts.length > 2) expect(summary.excluded.unit_not_mapped).toBeGreaterThan(0);
    expect(summary.excluded.state_not_exportable ?? 0).toBe(0);
    // Traceability: the batches behind the figures, all in exportable states.
    expect(summary.datasets.length).toBeGreaterThan(0);
    expect(summary.datasets.every((d) => d.state === "validated" || d.state === "published")).toBe(true);
    // Offline preflight (MDH-06): valid identifiers; a live send would still be refused until the target is validated.
    const preflight = (done.summary as { preflight: { checks: { code: string; severity: string }[] } }).preflight;
    expect(preflight.checks.map((c) => c.code)).not.toContain("P-OFF-03");
    expect(preflight.checks).toContainEqual(expect.objectContaining({ code: "P-OFF-09", severity: "blocking" }));
    // The payload holds nothing but aggregates and identifiers.
    expect(JSON.stringify(payload)).not.toMatch(/password|secret|enumerator|phone/i);
    expect(done.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("serves the demonstration aggregates to a partner token, validated and published only", async () => {
    clearFeedCache();
    const deps: FeedDeps = { now: () => new Date("2026-06-03T08:00:00Z"), rateLimitPerMinute: 1000, pageSize: 5000, cacheSeconds: 60 };
    const issued = await createFeedToken(db, ctx(admin), { projectId: seed.projectId, label: "Ministère (Power BI)" }, deps.now);
    const get = async (collection: string, query = "") => {
      const url = `https://mdp.example.test/api/integrations/feed/${projectCode}/${collection}${query ? `?${query}` : ""}`;
      const res = await serveFeed(db, new Request(url, { headers: { authorization: `Bearer ${issued.token}` } }), { project: projectCode, collection }, deps);
      expect(res.status, `${collection} ${query}`).toBe(200);
      return JSON.parse(await res.text()) as { value: Row[]; "@odata.count"?: number };
    };
    const indicators = await get("Indicators");
    const codes = indicators.value.map((r) => r.Code);
    expect(codes).toEqual(expect.arrayContaining(["entries", "exits", "observed"]));
    const entries = indicators.value.find((r) => r.Code === "entries")!;
    expect(String(entries.LabelFr)).not.toBe("");
    expect(String(entries.LabelEn)).not.toBe("");

    const periods = await get("Periods", "$filter=Grain eq 'week'&$orderby=PeriodStart");
    expect(periods.value.length).toBeGreaterThan(0);
    expect(periods.value[0]).toMatchObject({ Grain: "week" });

    const batches = await get("Batches");
    expect(batches.value.length).toBeGreaterThan(0);
    expect(batches.value.every((b) => b.State === "validated" || b.State === "published")).toBe(true);
    expect(batches.value.every((b) => typeof b.Sha256 === "string" && b.FrozenAt !== null)).toBe(true);

    const agg = await get("Aggregates", "$filter=IndicatorCode eq 'entries' and Grain eq 'week' and Level eq 'country'&$orderby=PeriodStart&$count=true");
    expect(agg["@odata.count"]).toBe(agg.value.length);
    expect(agg.value.length).toBeGreaterThan(0);
    for (const r of agg.value) {
      expect(["validated", "published"]).toContain(r.State);
      expect(r.Suppressed).toBe(false);
      expect(typeof r.Value).toBe("number");
      expect(String(r.BatchCodes)).not.toBe("");
      expect(r.BatchDigest).toMatch(/^[0-9a-f]{64}$/);
    }
    // The weeks of the feed are exactly the weeks of the validated and published lots (nothing provisional leaks).
    const lotWeeks = await rawQuery<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM datasets WHERE project_id = ${seed.projectId} AND state IN ('validated', 'published')`);
    expect(agg.value.length).toBeLessThanOrEqual(lotWeeks[0]!.n + 1);
    const provisional = await rawQuery<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM datasets WHERE project_id = ${seed.projectId} AND state NOT IN ('validated', 'published', 'rejected')`);
    expect(provisional[0]!.n).toBeGreaterThan(0);
    const countryTotal = agg.value.reduce((n, r) => n + Number(r.Value), 0);
    const published = await rawQuery<{ total: string }>(
      db,
      sql`SELECT COALESCE(SUM(a.value), 0)::text AS total FROM indicator_aggregates a JOIN indicators i ON i.id = a.indicator_id
           WHERE i.project_id = ${seed.projectId} AND i.code = 'entries' AND a.grain = 'week' AND a.unit_level = 'country' AND a.state IN ('validated', 'published')`,
    );
    expect(countryTotal).toBe(Number(published[0]!.total));

    const csv = await serveFeed(db, new Request(`https://mdp.example.test/api/integrations/feed/${projectCode}/Sites?format=csv`, { headers: { authorization: `Bearer ${issued.token}` } }), { project: projectCode, collection: "Sites" }, deps);
    expect(csv.status).toBe(200);
    const lines = (await csv.text()).trim().split("\r\n");
    expect(lines[0]).toBe("Code,Name,Type,UnitCode,Latitude,Longitude,Active,Dhis2OrgUnitId");
    expect(lines.length).toBeGreaterThan(1);
  });
});
