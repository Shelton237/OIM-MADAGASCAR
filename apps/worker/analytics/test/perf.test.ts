import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "@mdp/db";
import { refreshProject } from "../src/compute";
import { mapChoropleth, mapSymbols, mapTimeline, runQuery, type ContractContext } from "../src/contract";
import { buildFactsSql, clearFactCache } from "../src/facts";
import { findIndicator, type IndicatorRecord } from "../src/indicators";
import { buildFactSelect } from "../src/metrics";
import { readBreakdown, readKpi, readPanel, readSeries, resolveFilters } from "../src/read";
import { PRODUCTION_SOURCE } from "../src/source";
import { aggRows, closeDb, countryId, makeIndicator, makeProject, makeUser, openDb, TEST_URL, type World } from "./helpers";

/**
 * R-NF-6 / R-NF-7 measurements on 100,000 submissions stored in the real ingestion tables (through the production views).
 * Heavy: run with ANALYTICS_PERF=1 [ANALYTICS_PERF_OUT=<file>]. The report is the source of docs/api/analytics-performance.md.
 */
const run = process.env.ANALYTICS_PERF && TEST_URL ? it : it.skip;
const dialect = new PgDialect();
const N = Number(process.env.ANALYTICS_PERF_N ?? 100_000);

run("dashboard and map screens read 100,000 submissions in well under 3 s", async () => {
  const db: Db = openDb();
  const out: string[] = [];
  const log = (s: string) => out.push(s);
  const time = async <T>(label: string, fn: () => Promise<T>): Promise<{ ms: number; value: T }> => {
    const t0 = performance.now();
    const value = await fn();
    const ms = performance.now() - t0;
    log(`${label}: ${ms.toFixed(1)} ms`);
    return { ms, value };
  };
  const explain = async (label: string, q: SQL) => {
    const { sql: text, params } = dialect.sqlToQuery(q);
    const r = await db.$client.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) ${text}`, params as unknown[]);
    log(`\n--- ${label}\n${r.rows.map((x: Record<string, string>) => x["QUERY PLAN"]).join("\n")}`);
  };

  const cid = await countryId(db);
  const projectId = await makeProject(db, cid);
  const regions = Array.from({ length: 22 }, () => randomUUID());
  const districts = Array.from({ length: 110 }, () => randomUUID());
  const siteIds = Array.from({ length: 30 }, () => randomUUID());
  const formId = randomUUID();
  const tag = projectId.slice(0, 8);

  await time("load geography, forms, sites, 18 lots", async () => {
    for (const [i, id] of regions.entries()) {
      await db.execute(sql`INSERT INTO admin_units (id, country_id, level, name, name_key, national_code) VALUES (${id}::uuid, ${cid}::uuid, 'region', ${"R" + i + tag}, ${"r" + i + tag}, ${"R" + i + tag})`);
    }
    for (const [i, id] of districts.entries()) {
      await db.execute(sql`INSERT INTO admin_units (id, country_id, level, parent_id, name, name_key, national_code) VALUES (${id}::uuid, ${cid}::uuid, 'district', ${regions[i % 22]}::uuid, ${"D" + i + tag}, ${"d" + i + tag}, ${"D" + i + tag})`);
    }
    for (const [i, id] of siteIds.entries()) {
      await db.execute(sql`INSERT INTO sites (id, country_id, code, name, name_key, type, latitude, longitude, unit_id) VALUES (${id}::uuid, ${cid}::uuid, ${"S" + i + tag}, ${"Site " + i}, ${"site" + i + tag}, 'flow_monitoring_point', ${-12 - i * 0.3}, ${44 + i * 0.2}, ${districts[i * 3]}::uuid)`);
    }
    await db.execute(sql`INSERT INTO forms (id, country_id, asset_uid, name, project_id) VALUES (${formId}::uuid, ${cid}::uuid, ${"frm" + tag}, 'Flow monitoring', ${projectId}::uuid)`);
    await db.execute(sql`INSERT INTO datasets (country_id, project_id, code, name, state)
      SELECT ${cid}::uuid, ${projectId}::uuid, 'LOT-' || g, 'Lot ' || g, (ARRAY['validated','validated','published','provisional','under_review'])[1 + g % 5] FROM generate_series(0, 17) g`);
  });

  await time(`load ${N} submissions + lot links`, async () => {
    await db.execute(sql`
      INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, unit_id, unit_level, site_id, subject_count)
      SELECT gen_random_uuid(), gen_random_uuid(), ${cid}::uuid, ${projectId}::uuid, ${formId}::uuid,
             (date '2026-01-01' + (g % 120))::timestamp AT TIME ZONE 'UTC' + (g % 86000) * interval '1 second', 'webhook',
             jsonb_build_object('dir', CASE WHEN g % 2 = 0 THEN 'in' ELSE 'out' END, 'sex', CASE WHEN g % 5 < 2 THEN 'f' ELSE 'm' END,
                                'age', 15 + g % 60, 'n', 1 + g % 9, 'transport', (ARRAY['air','bus','taxi','boat'])[1 + g % 4]),
             'x', date '2026-01-01' + (g % 120),
             (ARRAY[${sql.raw(districts.map((d) => `'${d}'`).join(","))}]::uuid[])[1 + g % 110], 'district',
             CASE WHEN g % 5 < 2 THEN (ARRAY[${sql.raw(siteIds.map((d) => `'${d}'`).join(","))}]::uuid[])[1 + g % 30] END, 1 + g % 4
      FROM generate_series(1, ${N}) g`);
    await db.execute(sql`
      INSERT INTO dataset_submissions (dataset_id, submission_id)
      SELECT d.id, s.id FROM submissions s
      JOIN (SELECT id, (substring(code from 5))::int AS n FROM datasets WHERE project_id = ${projectId}::uuid) d ON d.n = ((s.event_date - date '2026-01-01') / 7)
      WHERE s.project_id = ${projectId}::uuid`);
    await db.execute(sql`ANALYZE submissions`);
    await db.execute(sql`ANALYZE dataset_submissions`);
  });
  const [cnt] = (await db.execute(sql`SELECT count(*)::int AS n FROM analytics_observations WHERE project_id = ${projectId}::uuid`)).rows as { n: number }[];
  log(`observations visible through the production view: ${cnt!.n}`);
  expect(cnt!.n).toBe(N);

  const w = { countryId: cid, projectId } as World;
  const eq = (field: string, value: string) => ({ op: "eq" as const, field, value });
  const ids = {
    entries: await makeIndicator(db, w, "entries", { kind: "count", filter: eq("dir", "in") }, { display: { kpi: true, mapLayer: true } }),
    exits: await makeIndicator(db, w, "exits", { kind: "count", filter: eq("dir", "out") }),
    interviews: await makeIndicator(db, w, "interviews", { kind: "count" }),
    travellers: await makeIndicator(db, w, "travellers", { kind: "sum", field: "n" }),
    female: await makeIndicator(db, w, "female_share", { kind: "ratio", numerator: { kind: "count", filter: eq("sex", "f") }, denominator: { kind: "count" }, scale: 100 }),
    transport: await makeIndicator(db, w, "transport", { kind: "breakdown", field: "transport" }),
  };

  await time("FIRST refresh = full build of 6 indicators (3 grains, 5 levels)", () => refreshProject(db, projectId));
  const [agg] = (await db.execute(sql`SELECT count(*)::int AS n, pg_size_pretty(pg_total_relation_size('indicator_aggregates')) AS size FROM indicator_aggregates WHERE project_id = ${projectId}::uuid`)).rows as { n: number; size: string }[];
  log(`indicator_aggregates rows for the project: ${agg!.n} (table + indexes ${agg!.size})`);

  // Incremental: one weekly lot changes state and 500 new submissions arrive.
  await db.execute(sql`UPDATE datasets SET state = 'validated', state_changed_at = now() WHERE project_id = ${projectId}::uuid AND code = 'LOT-3'`);
  await db.execute(sql`
    INSERT INTO submissions (id, kobo_uuid, country_id, project_id, form_id, submitted_at, received_via, payload, payload_sha256, event_date, unit_id, unit_level, subject_count)
    SELECT gen_random_uuid(), gen_random_uuid(), ${cid}::uuid, ${projectId}::uuid, ${formId}::uuid, timestamptz '2026-04-29 09:00:00+00', 'webhook', '{"dir":"in","n":3}'::jsonb, 'x', date '2026-04-29',
           ${districts[0]}::uuid, 'district', 1 FROM generate_series(1, 500)`);
  const inc = await time("INCREMENTAL refresh (1 lot of 7 days changed + 500 new records)", () => refreshProject(db, projectId, { overlapMinutes: 0 }));
  log(`incremental result: ${JSON.stringify({ days: inc.value.daysRecomputed, incremental: inc.value.incremental.length })}`);
  const idle = await time("IDLE refresh (nothing changed)", () => refreshProject(db, projectId, { overlapMinutes: 0 }));
  expect(idle.value.daysRecomputed).toBe(0);
  const check = await aggRows(db, ids.entries, sql`grain = 'month' AND unit_level = 'country'`);
  expect(check.length).toBeGreaterThan(0);

  const user = await makeUser(db, cid, [{ role: "country_analyst", projectId }]);
  const c: ContractContext = { db, user, countryId: cid, locale: "fr", today: "2026-04-30" };
  const get = async (id: string): Promise<IndicatorRecord> => (await findIndicator(db, id))!;
  const [entries, exits, interviews, travellers, female, transport] = await Promise.all([ids.entries, ids.exits, ids.interviews, ids.travellers, ids.female, ids.transport].map(get)) as IndicatorRecord[];
  const f = (extra: Record<string, unknown> = {}) => resolveFilters({ lastDays: 90, ...extra } as never, "day", "2026-04-30");

  const screen = async () => {
    const t0 = performance.now();
    await Promise.all([entries, exits, interviews, travellers, female].map((i) => readKpi(c, i!, f(), 7)));
    await mapChoropleth(c, entries!, f(), "2026-04-29", "day", "district");
    await mapSymbols(c, entries!, f(), "2026-04-29", "day");
    await mapTimeline(c, entries!, f());
    await readSeries(c, entries!, f());
    await readSeries(c, exits!, f());
    await readPanel(c, entries!, f({ unitId: districts[0] }), { countryId: cid });
    await readBreakdown(c, transport!, f());
    return performance.now() - t0;
  };
  await screen(); // warm-up (plan cache)
  const samples: number[] = [];
  for (let i = 0; i < 7; i++) samples.push(await screen());
  samples.sort((a, b) => a - b);
  log(`\nDASHBOARD + MAP screen (5 KPIs, choropleth, symbols, timeline, 2 series, panel, breakdown): median ${samples[3]!.toFixed(0)} ms, worst ${samples[6]!.toFixed(0)} ms over 7 runs`);
  expect(samples[6]!).toBeLessThan(3000);

  const one = async (label: string, fn: () => Promise<unknown>) => {
    await fn();
    const t = await time(label, fn);
    return t.ms;
  };
  await one("  choropleth (1 day, 110 districts)", () => mapChoropleth(c, entries!, f(), "2026-04-29", "day", "district"));
  await one("  timeline (national, all days)", () => mapTimeline(c, entries!, f()));
  await one("  /query groupBy site, 90 days", () => runQuery(c, entries!, f(), "site"));
  clearFactCache();
  await time("  /query with a field filter (observations path, 90 days), first call", () => runQuery(c, entries!, f({ fields: eq("sex", "f") }), "none"));
  await time("  same query again (60 s cache)", () => runQuery(c, entries!, f({ fields: eq("sex", "f") }), "none"));

  // ---- execution plans
  const base = { src: PRODUCTION_SOURCE, indicator: entries!, grain: "day" as const };
  await explain("choropleth read: one day, all districts", buildFactsSql({ ...base, from: "2026-04-29", to: "2026-04-29", level: "district", groupBy: ["unit"] }));
  await explain("legend scale: all periods, all districts", buildFactsSql({ ...base, level: "district", groupBy: ["unit", "period"] }));
  await explain("national series, 90 days", buildFactsSql({ ...base, from: "2026-02-01", to: "2026-04-30", level: "country", groupBy: ["period"] }));
  await explain("one district over time (side panel / threshold target)", buildFactsSql({ ...base, level: "district", unitId: districts[0], groupBy: ["period"] }));
  await explain("monthly national total", buildFactsSql({ ...base, grain: "month", level: "country", groupBy: [] }));
  await explain("threshold window: 7 days by site", buildFactsSql({ ...base, from: "2026-04-24", to: "2026-04-30", level: "site", groupBy: ["site"] }));
  await explain("incremental change detection: analytics_dirty_days(project, since)", sql`SELECT d.day::text, d.form_key FROM analytics_dirty_days(${projectId}::uuid, now() - interval '5 minutes') d`);
  await explain("(for comparison) change detection by filtering the view on updated_at", sql`SELECT DISTINCT o.observed_on::text AS day, o.form_key FROM analytics_observations o WHERE o.project_id = ${projectId}::uuid AND o.updated_at >= now() - interval '5 minutes'`);
  await explain("daily recompute of ONE day for one indicator (INSERT source)", buildFactSelect({ src: PRODUCTION_SOURCE, indicator: { id: entries!.id, projectId, formKey: null, definition: entries!.definition }, grain: "day", days: ["2026-02-10"] }));
  await explain("ad-hoc field filter, 90 days", buildFactsSql({ ...base, from: "2026-02-01", to: "2026-04-30", level: "country", groupBy: [], fields: eq("sex", "f") }));

  const file = process.env.ANALYTICS_PERF_OUT;
  if (file) writeFileSync(file, out.join("\n") + "\n", "utf8");
  else console.log(out.join("\n"));
  await closeDb(db);
}, 900_000);

afterAll(() => undefined);
beforeAll(() => undefined);
