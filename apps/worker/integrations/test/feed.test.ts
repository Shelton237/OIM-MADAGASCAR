import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditEvents, feedAccessLog, feedTokens, projects } from "@mdp/db";
import { FEED_COLLECTIONS } from "@mdp/shared";
import {
  applyQuery,
  buildMetadata,
  clearFeedCache,
  createFeedToken,
  ENTITY_SETS,
  feedCsv,
  listFeedAccesses,
  listFeedTokens,
  parseFilter,
  parseQueryOptions,
  periodInfo,
  revokeFeedToken,
  serveFeed,
  type FeedDeps,
  type Row,
} from "../src";
import { ensureCountry, makeProject, makeUser, ctxOf } from "../../../../packages/db/test/helpers";
import { describeDb, rawQuery, useWorld } from "./db-helpers";

// ------------------------------------------------------------------ contract (no database)

describe("OData contract of the validated data feed", () => {
  it("publishes a CSDL document with one entity set per collection and a key on each type", () => {
    const xml = buildMetadata();
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(xml).toContain('Version="4.0"');
    for (const c of FEED_COLLECTIONS) {
      expect(xml).toContain(`<EntitySet Name="${c}" EntityType="Mdp.Feed.${ENTITY_SETS[c].entity}"/>`);
      expect(xml).toContain(`<EntityType Name="${ENTITY_SETS[c].entity}">\n      <Key><PropertyRef Name="${ENTITY_SETS[c].key}"/></Key>`);
    }
    // Well-formed enough for an XML parser: every opened element is closed.
    expect((xml.match(/<EntityType /g) ?? []).length).toBe((xml.match(/<\/EntityType>/g) ?? []).length);
  });

  it("exposes no property that could carry a person (R-NF-15)", () => {
    const forbidden = /name$|phone|email|enumerator|respondent|gps|address|birth/i;
    for (const set of Object.values(ENTITY_SETS)) {
      for (const p of set.properties) {
        // Unit and site names are reference data, not people.
        if (p.name === "Name" && (set.name === "Units" || set.name === "Sites" || set.name === "Batches")) continue;
        expect(p.name, `${set.name}.${p.name}`).not.toMatch(forbidden);
      }
    }
  });

  it("parses conjunctions of comparisons and refuses the rest", () => {
    const set = ENTITY_SETS.Aggregates;
    expect(parseFilter("IndicatorCode eq 'entries' and PeriodStart ge 2026-03-01 and Level eq 'district'", set)).toEqual([
      { property: "IndicatorCode", op: "eq", value: "entries" },
      { property: "PeriodStart", op: "ge", value: "2026-03-01" },
      { property: "Level", op: "eq", value: "district" },
    ]);
    expect(parseFilter("Value gt 10 and Suppressed eq false and UnitCode eq 'O''Brien'", set)).toEqual([
      { property: "Value", op: "gt", value: 10 },
      { property: "Suppressed", op: "eq", value: false },
      { property: "UnitCode", op: "eq", value: "O'Brien" },
    ]);
    expect(parseFilter("SiteCode eq 'Grand and Co'", set)).toEqual([{ property: "SiteCode", op: "eq", value: "Grand and Co" }]);
    expect(() => parseFilter("Level eq 'a' or Level eq 'b'", set)).toThrow(/invalid_filter|Unsupported/);
    expect(() => parseFilter("Nope eq 1", set)).toThrow(/unknown property/);
    expect(() => parseFilter("Value eq 'ten'", set)).toThrow(/cannot be compared/);
    expect(() => parseFilter("startswith(IndicatorCode, 'e')", set)).toThrow(/Unsupported/);
  });

  it("filters, orders, pages and counts in memory", () => {
    const rows: Row[] = Array.from({ length: 12 }, (_, i) => ({ Id: `r${i}`, IndicatorCode: i % 2 ? "entries" : "exits", Value: i, Level: "district" }));
    const q = parseQueryOptions(new URLSearchParams("$filter=IndicatorCode eq 'entries'&$orderby=Value desc&$top=2&$skip=1&$count=true&$select=Id,Value"), ENTITY_SETS.Aggregates, 5000);
    const page = applyQuery(rows, q, 5000);
    expect(page.total).toBe(6);
    expect(page.rows).toEqual([
      { Id: "r9", Value: 9 },
      { Id: "r7", Value: 7 },
    ]);
    expect(page.nextSkip).toBe(3);
    // Server page size caps $top and announces the next page.
    const capped = applyQuery(rows, parseQueryOptions(new URLSearchParams("$top=100"), ENTITY_SETS.Aggregates, 5), 5);
    expect(capped.rows.length).toBe(5);
    expect(capped.nextSkip).toBe(5);
    expect(() => parseQueryOptions(new URLSearchParams("$expand=Units"), ENTITY_SETS.Aggregates, 5000)).toThrow(/Unsupported query option/);
    expect(() => parseQueryOptions(new URLSearchParams("$top=-1"), ENTITY_SETS.Aggregates, 5000)).toThrow(/non-negative/);
  });

  it("writes RFC 4180 CSV with a BOM, ISO dates, dot decimals and neutralised formulas", () => {
    const csv = feedCsv(
      [
        { Code: "=SUM(A1)", Name: 'Say "hi", twice', Level: "district", ParentCode: null, NationalCode: "1,2", IomCode: null, Dhis2OrgUnitId: null },
        { Code: "MG-01", Name: "Boeny", Level: "region", ParentCode: null, NationalCode: null, IomCode: null, Dhis2OrgUnitId: "OU1" },
      ],
      ENTITY_SETS.Units,
      null,
    );
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("﻿Code,Name,Level,ParentCode,NationalCode,IomCode,Dhis2OrgUnitId");
    expect(lines[1]).toBe(`'=SUM(A1),"Say ""hi"", twice",district,,"1,2",,`);
    expect(lines[2]).toBe("MG-01,Boeny,region,,,,OU1");
    expect(feedCsv([{ Value: 12.5, Suppressed: true } as Row], ENTITY_SETS.Aggregates, ["Value", "Suppressed"]).split("\r\n")[1]).toBe("12.5,true");
  });

  it("derives period ends and labels from the stored grain", () => {
    expect(periodInfo("month", "2026-02-01")).toMatchObject({ id: "month:2026-02-01", end: "2026-02-28", label: "2026-02", year: 2026, month: 2, week: null });
    expect(periodInfo("week", "2025-12-29")).toMatchObject({ end: "2026-01-04", label: "2026-W01", year: 2026, week: 1 });
    expect(periodInfo("day", "2026-03-15")).toMatchObject({ end: "2026-03-15", label: "2026-03-15", month: 3 });
  });
});

// ------------------------------------------------------------------ database: tokens, security, data

describeDb("validated data feed over synthetic aggregates", () => {
  const world = useWorld("XF");
  let clock: Date;
  let deps: FeedDeps;
  let token: string;
  let tokenId: string;
  let otherProjectId: string;
  let projectCode: string;
  const BASE = "https://mdp.example.test/api/integrations/feed";

  const get = (path: string, init: { token?: string | null; headers?: Record<string, string>; project?: string; method?: string } = {}) => {
    const [collection, query = ""] = path.replace(/^\//, "").split("?");
    const url = `${BASE}/${init.project ?? projectCode}${collection ? `/${collection}` : ""}${query ? `?${query}` : ""}`;
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    const t = init.token === undefined ? token : init.token;
    if (t) headers.authorization = `Bearer ${t}`;
    return serveFeed(world().db, new Request(url, { method: init.method ?? "GET", headers }), { project: init.project ?? projectCode, collection: collection || undefined, ip: "203.0.113.5" }, deps);
  };
  const body = async (res: Response) => JSON.parse(await res.text()) as { value: Row[]; "@odata.count"?: number; "@odata.nextLink"?: string; error?: { code: string } };

  beforeAll(async () => {
    const w = world();
    const [p] = await w.db.select({ code: projects.code }).from(projects).where(eq(projects.id, w.projectId));
    projectCode = p!.code;
    // Project settings: minimum cell size 5 and the origin breakdown exposed as a flow.
    await w.db.update(projects).set({ settings: { analytics: { minCellSize: 5 }, feed: { flows: { origin_regions: "origin" } } } }).where(eq(projects.id, w.projectId));
    // Reference data: one region, two districts, one site.
    const [region] = await rawQuery<{ id: string }>(w.db, sql`INSERT INTO admin_units (country_id, level, name, name_key, national_code) VALUES (${w.countryId}, 'region', 'Boeny', 'boeny', 'XF-R1') RETURNING id`);
    const [d1] = await rawQuery<{ id: string }>(w.db, sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, dhis2_org_unit_id) VALUES (${w.countryId}, 'district', ${region!.id}, 'Mahajanga I', 'mahajanga-i', 'XF-D1', 'OUxfd1') RETURNING id`);
    const [d2] = await rawQuery<{ id: string }>(w.db, sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code) VALUES (${w.countryId}, 'district', ${region!.id}, 'Marovoay', 'marovoay', 'XF-D2') RETURNING id`);
    const [d3] = await rawQuery<{ id: string }>(w.db, sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code) VALUES (${w.countryId}, 'district', ${region!.id}, 'Ambato-Boeny', 'ambato-boeny', 'XF-D3') RETURNING id`);
    const [site] = await rawQuery<{ id: string }>(w.db, sql`INSERT INTO sites (country_id, code, name, name_key, type, latitude, longitude, unit_id) VALUES (${w.countryId}, 'XF-S1', 'Port', 'port', 'point_of_entry', -15.7, 46.3, ${d1!.id}) RETURNING id`);
    // Indicators: a count, a ratio and a breakdown.
    const ind = async (code: string, kind: string, definition: unknown, unit: unknown = null) =>
      (
        await rawQuery<{ id: string }>(
          w.db,
          sql`INSERT INTO indicators (country_id, project_id, code, name, unit, kind, definition) VALUES (${w.countryId}, ${w.projectId}, ${code}, ${JSON.stringify({ fr: `Indicateur ${code}`, en: `Indicator ${code}` })}::jsonb, ${unit ? JSON.stringify(unit) : null}::jsonb, ${kind}, ${JSON.stringify(definition)}::jsonb) RETURNING id`,
        )
      )[0]!.id;
    const entries = await ind("entries", "count", { kind: "count" }, { fr: "personnes", en: "people" });
    const share = await ind("share_women", "ratio", { kind: "ratio", numerator: { op: "count" }, denominator: { op: "count" }, scale: 100 });
    const origin = await ind("origin_regions", "breakdown", { kind: "breakdown", field: "origin_group" });
    await rawQuery(w.db, sql`UPDATE indicators SET display = '{"choiceLabels":{"boeny":{"fr":"Boeny","en":"Boeny"},"sofia":{"fr":"Sofia","en":"Sofia"}}}'::jsonb WHERE id = ${origin}`);
    const agg = (indicatorId: string, grain: string, start: string, level: string, unitId: string | null, siteId: string | null, state: string, value: number, n: number, category = "", denominator: number | null = null) =>
      rawQuery(
        w.db,
        sql`INSERT INTO indicator_aggregates (project_id, indicator_id, grain, period_start, unit_level, unit_id, site_id, state, category, value, denominator, n_records)
            VALUES (${w.projectId}, ${indicatorId}, ${grain}, ${start}::date, ${level}, ${unitId}, ${siteId}, ${state}, ${category}, ${value}, ${denominator}, ${n})`,
      );
    // March 2026 (month grain): published + validated country rows, two districts (one small), one site.
    await agg(entries, "month", "2026-03-01", "country", null, null, "published", 1200, 300);
    await agg(entries, "month", "2026-03-01", "country", null, null, "validated", 300, 80);
    await agg(entries, "month", "2026-03-01", "district", d1!.id, null, "published", 900, 250);
    await agg(entries, "month", "2026-03-01", "district", d2!.id, null, "published", 12, 3); // small cell (< 5 records)
    await agg(entries, "month", "2026-03-01", "district", d3!.id, null, "published", 288, 100); // hidden too (secondary suppression)
    await agg(entries, "month", "2026-03-01", "site", d1!.id, site!.id, "published", 900, 250);
    // Provisional and under-review rows must never appear.
    await agg(entries, "month", "2026-03-01", "country", null, null, "provisional", 5000, 999);
    await agg(entries, "month", "2026-04-01", "country", null, null, "under_review", 7000, 999);
    // April published only, so that period filters have something to separate.
    await agg(entries, "month", "2026-04-01", "country", null, null, "published", 800, 200);
    // Ratio with a denominator (scale 100).
    await agg(share, "month", "2026-03-01", "country", null, null, "published", 45, 100, "", 100);
    // Breakdown: base + two categories.
    await agg(origin, "month", "2026-03-01", "country", null, null, "published", 300, 300, "__base__");
    await agg(origin, "month", "2026-03-01", "country", null, null, "published", 200, 200, "boeny");
    await agg(origin, "month", "2026-03-01", "country", null, null, "published", 100, 100, "sofia");
    await agg(origin, "month", "2026-03-01", "country", null, null, "published", 0, 0, "__missing__");
    // Batches: one published and frozen, one provisional (never listed).
    await rawQuery(w.db, sql`INSERT INTO datasets (country_id, project_id, code, name, state, period_start, period_end, frozen_at, composition_sha256) VALUES (${w.countryId}, ${w.projectId}, 'LOT-2026-W10', 'Semaine 10', 'published', '2026-03-02', '2026-03-08', '2026-03-09T12:00:00Z', 'abc123')`);
    await rawQuery(w.db, sql`UPDATE datasets SET state_changed_at = '2026-03-09T12:00:00Z' WHERE project_id = ${w.projectId}`);
    await rawQuery(w.db, sql`INSERT INTO datasets (country_id, project_id, code, name, state, period_start, period_end) VALUES (${w.countryId}, ${w.projectId}, 'LOT-2026-W14', 'Semaine 14', 'provisional', '2026-03-30', '2026-04-05')`);
    await rawQuery(w.db, sql`INSERT INTO indicator_runs (indicator_id, project_id, computed_at, changed_at, definition_version) VALUES (${entries}, ${w.projectId}, '2026-04-10T08:00:00Z', '2026-04-10T08:00:00Z', 1)`);
    otherProjectId = (await makeProject(w.db, w.countryId)).id;
  });

  beforeEach(async () => {
    const w = world();
    clearFeedCache();
    clock = new Date("2026-05-01T10:00:00Z");
    deps = { now: () => clock, rateLimitPerMinute: 1000, pageSize: 5000, cacheSeconds: 60 };
    await w.db.delete(feedAccessLog);
    await w.db.delete(feedTokens);
    await rawQuery(w.db, sql`DELETE FROM rate_limits`);
    const created = await createFeedToken(w.db, w.admin, { projectId: w.projectId, label: "Ministère de la santé" }, deps.now);
    token = created.token;
    tokenId = created.id;
  });

  it("issues a token once, hashed at rest, and audits its creation (feed.token.create)", async () => {
    const w = world();
    expect(token).toMatch(/^mdpf_[A-Za-z0-9_-]{40,}$/);
    const [raw] = await rawQuery<{ token_sha256: string; token_hint: string }>(w.db, sql`SELECT token_sha256, token_hint FROM feed_tokens WHERE id = ${tokenId}`);
    expect(raw!.token_sha256).not.toContain(token.slice(5));
    expect(token.startsWith(raw!.token_hint)).toBe(true);
    const list = await listFeedTokens(w.db, w.countryId, w.projectId);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(token);
    expect(list[0]).toMatchObject({ label: "Ministère de la santé", status: "active", requestCount: 0 });
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, tokenId));
    expect(audit.map((a) => a.action)).toEqual(["feed.token.create"]);
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it("answers the service document and $metadata to a bearer token", async () => {
    const service = await get("");
    expect(service.status).toBe(200);
    expect(service.headers.get("odata-version")).toBe("4.0");
    const doc = JSON.parse(await service.text()) as { value: { name: string; kind: string; url: string }[]; "@odata.context": string };
    expect(doc["@odata.context"]).toBe(`${BASE}/${projectCode}/$metadata`);
    expect(doc.value.map((v) => v.name)).toEqual([...FEED_COLLECTIONS]);
    const meta = await get("$metadata");
    expect(meta.status).toBe(200);
    expect(meta.headers.get("content-type")).toContain("application/xml");
    expect(await meta.text()).toContain('<EntitySet Name="Aggregates"');
  });

  it("serves only validated and published aggregates, with the batch trace and hidden small cells", async () => {
    const res = await get("Aggregates?$filter=IndicatorCode eq 'entries'&$orderby=Level,UnitCode&$count=true");
    expect(res.status).toBe(200);
    const b = await body(res);
    expect(b["@odata.count"]).toBe(b.value.length);
    const country = b.value.filter((r) => r.Level === "country");
    expect(country.map((r) => [r.PeriodId, r.Value, r.State, r.Records])).toEqual([
      ["month:2026-03-01", 1500, "validated", 380], // published + validated summed, labelled by the least advanced
      ["month:2026-04-01", 800, "published", 200], // the under_review April row never adds up
    ]);
    const march = country[0]!;
    expect(march).toMatchObject({ PeriodStart: "2026-03-01", PeriodEnd: "2026-03-31", Grain: "month", Category: "*", BatchCodes: "LOT-2026-W10" });
    expect(march.BatchDigest).toMatch(/^[0-9a-f]{64}$/);
    const districts = b.value.filter((r) => r.Level === "district");
    expect(districts.find((r) => r.UnitCode === "XF-D1")).toMatchObject({ Value: 900, Suppressed: false, Records: 250 });
    // Fewer than 5 records: hidden, and nothing about it leaks (value, records, denominator all null).
    expect(districts.find((r) => r.UnitCode === "XF-D2")).toMatchObject({ Value: null, Records: null, Suppressed: true });
    // Secondary suppression: the smallest remaining sibling is hidden too, so the small cell cannot be derived from the total.
    expect(districts.find((r) => r.UnitCode === "XF-D3")).toMatchObject({ Value: null, Suppressed: true });
    expect(b.value.find((r) => r.Level === "site")).toMatchObject({ SiteCode: "XF-S1", UnitCode: "XF-D1", Value: 900 });
    expect(b.value.some((r) => r.State !== "validated" && r.State !== "published")).toBe(false);
    expect(JSON.stringify(b)).not.toMatch(/provisional|under_review/);
  });

  it("divides ratios at read time and keeps the base of a breakdown as category '*'", async () => {
    const ratio = (await body(await get("Aggregates?$filter=IndicatorCode eq 'share_women'"))).value;
    expect(ratio).toHaveLength(1);
    expect(ratio[0]).toMatchObject({ Value: 45, Denominator: 100 });
    const origin = (await body(await get("Aggregates?$filter=IndicatorCode eq 'origin_regions'&$orderby=Category"))).value;
    expect(origin.map((r) => [r.Category, r.Value])).toEqual([
      ["*", 300],
      ["boeny", 200],
      ["sofia", 100],
    ]);
  });

  it("lists indicators, periods, units, sites, batches and the configured flows", async () => {
    const indicators = (await body(await get("Indicators"))).value;
    expect(indicators.map((r) => r.Code)).toEqual(["entries", "origin_regions", "share_women"]);
    expect(indicators[0]).toMatchObject({ LabelFr: "Indicateur entries", LabelEn: "Indicator entries", UnitFr: "personnes", UnitEn: "people", Kind: "count", Levels: "country,district,site" });
    const periods = (await body(await get("Periods"))).value;
    expect(periods.map((r) => r.Id)).toEqual(["month:2026-03-01", "month:2026-04-01"]);
    const units = (await body(await get("Units"))).value;
    expect(units.map((r) => [r.Code, r.Level, r.ParentCode, r.Dhis2OrgUnitId])).toEqual([
      ["XF-R1", "region", null, null],
      ["XF-D1", "district", "XF-R1", "OUxfd1"],
      ["XF-D2", "district", "XF-R1", null],
      ["XF-D3", "district", "XF-R1", null],
    ]);
    const sites = (await body(await get("Sites"))).value;
    expect(sites).toEqual([{ Code: "XF-S1", Name: "Port", Type: "point_of_entry", UnitCode: "XF-D1", Latitude: -15.7, Longitude: 46.3, Active: true, Dhis2OrgUnitId: null }]);
    const batches = (await body(await get("Batches"))).value;
    expect(batches.map((r) => r.Code)).toEqual(["LOT-2026-W10"]);
    expect(batches[0]).toMatchObject({ State: "published", Sha256: "abc123", PeriodStart: "2026-03-02", PeriodEnd: "2026-03-08", Records: 0 });
    const flows = (await body(await get("Flows?$orderby=Category"))).value;
    expect(flows.map((r) => [r.Role, r.Category, r.CategoryLabelFr, r.Value])).toEqual([
      ["origin", "boeny", "Boeny", 200],
      ["origin", "sofia", "Sofia", 100],
    ]);
  });

  it("returns CSV on request, for Excel and tools without OData", async () => {
    const res = await get("Units?format=csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(`${projectCode}-Units.csv`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).split("\r\n");
    expect(lines[0]).toBe("Code,Name,Level,ParentCode,NationalCode,IomCode,Dhis2OrgUnitId");
    expect(lines[2]).toBe("XF-D1,Mahajanga I,district,XF-R1,XF-D1,,OUxfd1");
    const viaAccept = await get("Periods", { headers: { accept: "text/csv" } });
    expect(viaAccept.headers.get("content-type")).toContain("text/csv");
  });

  it("pages with @odata.nextLink that never carries the URL key", async () => {
    const w = world();
    const urlToken = await createFeedToken(w.db, w.admin, { projectId: w.projectId, label: "Power BI Service", scope: { collections: [], levels: [], allowUrlKey: true } }, deps.now);
    deps = { ...deps, pageSize: 2 };
    const res = await serveFeed(w.db, new Request(`${BASE}/${projectCode}/Aggregates?key=${urlToken.token}&$count=true`), { project: projectCode, collection: "Aggregates" }, deps);
    expect(res.status).toBe(200);
    const b = await body(res);
    expect(b.value).toHaveLength(2);
    expect(b["@odata.count"]).toBeGreaterThan(2);
    expect(b["@odata.nextLink"]).toContain("%24skip=2");
    expect(b["@odata.nextLink"]).not.toContain("key=");
    expect(b["@odata.nextLink"]).not.toContain(urlToken.token);
  });

  it("supports conditional requests: ETag, Last-Modified and 304", async () => {
    const first = await get("Aggregates");
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers.get("last-modified")).toBe(new Date("2026-04-10T08:00:00Z").toUTCString());
    expect(first.headers.get("cache-control")).toBe("private, max-age=60");
    const again = await get("Aggregates", { headers: { "if-none-match": etag as string } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    // Another representation (CSV, other filter) has another tag.
    expect((await get("Aggregates?format=csv")).headers.get("etag")).not.toBe(etag);
    expect((await get("Aggregates?$top=1")).headers.get("etag")).not.toBe(etag);
  });

  it("never answers 304 nor serves the cache after a stricter small-cell threshold (SEC-04)", async () => {
    const w = world();
    const path = "Aggregates?$filter=IndicatorCode eq 'entries' and Level eq 'district' and UnitCode eq 'XF-D1'";
    const first = await get(path);
    const etag = first.headers.get("etag") as string;
    expect((await body(first)).value.map((r) => [r.Value, r.Suppressed])).toEqual([[900, false]]);
    const settings = { analytics: { minCellSize: 5 }, feed: { flows: { origin_regions: "origin" } } };
    try {
      // The data do not change, only the threshold (cache still warm, same Last-Modified).
      await w.db.update(projects).set({ settings: { ...settings, analytics: { minCellSize: 300 } } }).where(eq(projects.id, w.projectId));
      const after = await get(path, { headers: { "if-none-match": etag } });
      expect(after.status).toBe(200);
      expect(after.headers.get("etag")).not.toBe(etag);
      expect(after.headers.get("last-modified")).toBe(first.headers.get("last-modified"));
      // 250 records, below the new threshold: hidden at once.
      expect((await body(after)).value.map((r) => [r.Value, r.Suppressed])).toEqual([[null, true]]);
    } finally {
      await w.db.update(projects).set({ settings }).where(eq(projects.id, w.projectId));
    }
  });

  it("lists only the sites the project publishes data for (SEC-05)", async () => {
    const w = world();
    await rawQuery(w.db, sql`INSERT INTO sites (country_id, code, name, name_key, type, latitude, longitude) VALUES (${w.countryId}, 'XF-S9', 'Other project site', 'other-project-site', 'point_of_entry', -12.3, 49.3) ON CONFLICT DO NOTHING`);
    const sites = (await body(await get("Sites"))).value;
    expect(sites.map((r) => r.Code)).toEqual(["XF-S1"]);
  });

  it("refuses missing, unknown, revoked and expired tokens with 401 and a challenge", async () => {
    const w = world();
    const missing = await get("Aggregates", { token: null });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");
    expect((await body(missing)).error?.code).toBe("token_missing");
    expect((await body(await get("Aggregates", { token: "mdpf_not-a-real-token" }))).error?.code).toBe("token_invalid");
    expect((await body(await get("Aggregates", { token: "Basic abc" }))).error?.code).toBe("token_invalid");

    const expiring = await createFeedToken(w.db, w.admin, { projectId: w.projectId, label: "OMS", expiresAt: "2026-06-01T00:00:00Z" }, deps.now);
    expect((await get("Aggregates", { token: expiring.token })).status).toBe(200);
    clock = new Date("2026-06-02T00:00:00Z");
    const expired = await get("Aggregates", { token: expiring.token });
    expect(expired.status).toBe(401);
    expect((await body(expired)).error?.code).toBe("token_expired");

    const revoked = await revokeFeedToken(w.db, w.admin, tokenId, deps.now);
    expect(revoked.status).toBe("revoked");
    const after = await get("Aggregates");
    expect(after.status).toBe(401);
    expect((await body(after)).error?.code).toBe("token_revoked");
    const audit = await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, tokenId));
    expect(audit.map((a) => a.action).filter((a) => a.startsWith("feed.token.")).sort()).toEqual(["feed.token.create", "feed.token.revoke"]);
    // Refusals of a known token are journalled too.
    const log = await listFeedAccesses(w.db, w.countryId, tokenId);
    expect(log[0]).toMatchObject({ status: 401, rowCount: 0 });
    // Creating a token already expired is refused.
    await expect(createFeedToken(w.db, w.admin, { projectId: w.projectId, label: "x", expiresAt: "2020-01-01T00:00:00Z" }, deps.now)).rejects.toMatchObject({ code: "expiry_in_past" });
  });

  it("keeps a token inside its project, its collections and its levels", async () => {
    const w = world();
    // Another project of the same country: 404, never its data.
    const [other] = await w.db.select({ code: projects.code }).from(projects).where(eq(projects.id, otherProjectId));
    expect((await get("Aggregates", { project: other!.code })).status).toBe(404);
    expect((await get("Aggregates", { project: otherProjectId })).status).toBe(404);
    // The project id works like the code.
    expect((await get("Periods", { project: w.projectId })).status).toBe(200);
    // Scope: Aggregates at district level only.
    const limited = await createFeedToken(w.db, w.admin, { projectId: w.projectId, label: "Cluster", scope: { collections: ["Aggregates", "Units"], levels: ["district"], allowUrlKey: false } }, deps.now);
    const denied = await get("Sites", { token: limited.token });
    expect(denied.status).toBe(403);
    expect((await body(denied)).error?.code).toBe("scope_denied");
    const doc = JSON.parse(await (await get("", { token: limited.token })).text()) as { value: { name: string }[] };
    expect(doc.value.map((v) => v.name)).toEqual(["Aggregates", "Units"]);
    const rows = (await body(await get("Aggregates", { token: limited.token }))).value;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.Level === "district")).toBe(true);
    const units = (await body(await get("Units", { token: limited.token }))).value;
    expect(units.every((r) => r.Level === "district")).toBe(true);
    // The URL key is refused unless the token allows it.
    const viaUrl = await serveFeed(w.db, new Request(`${BASE}/${projectCode}/Units?key=${limited.token}`), { project: projectCode, collection: "Units" }, deps);
    expect(viaUrl.status).toBe(401);
    // Unknown collection, unsupported filter: clear errors.
    expect((await get("Submissions")).status).toBe(404);
    const bad = await get("Aggregates?$filter=Level eq 'a' or Level eq 'b'");
    expect(bad.status).toBe(422);
    expect((await body(bad)).error?.code).toBe("invalid_filter");
    expect((await get("Aggregates", { method: "POST" })).status).toBe(405);
  });

  it("limits the rate per token and journals every access with a daily audit summary", async () => {
    const w = world();
    deps = { ...deps, rateLimitPerMinute: 3 };
    expect((await get("Periods")).status).toBe(200);
    expect((await get("Periods?$top=1")).status).toBe(200);
    expect((await get("Units")).status).toBe(200);
    const limited = await get("Units");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const log = await listFeedAccesses(w.db, w.countryId, tokenId);
    expect(log.map((l) => [l.collection, l.status])).toEqual([
      ["Units", 429],
      ["Units", 200],
      ["Periods", 200],
      ["Periods", 200],
    ]);
    expect(log[1]!.rowCount).toBe(4);
    const [view] = await listFeedTokens(w.db, w.countryId, w.projectId);
    expect(view).toMatchObject({ requestCount: 3, rowCount: 4 + 1 + 2 });
    expect(view!.lastAccessAt?.toISOString()).toBe(clock.toISOString());
    // One audit event marked the first access of the day; none per request.
    const reads = (await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, tokenId))).filter((a) => a.action === "feed.read");
    expect(reads).toHaveLength(1);
    expect(reads[0]!.newValue).toMatchObject({ day: "2026-05-01", firstAccess: clock.toISOString() });
    // The next day, the first access writes the summary of the previous one.
    clock = new Date("2026-05-02T06:00:00Z");
    await rawQuery(w.db, sql`DELETE FROM rate_limits`);
    expect((await get("Periods")).status).toBe(200);
    const next = (await w.db.select().from(auditEvents).where(eq(auditEvents.entityId, tokenId))).filter((a) => a.action === "feed.read");
    expect(next).toHaveLength(2);
    const summary = next.find((a) => "requests" in (a.newValue as object))!.newValue as { requests: number; rows: number; collections: { collection: string; requests: number; refused: number }[] };
    expect((next.find((a) => "requests" in (a.newValue as object))!.newValue as { day: string }).day).toBe("2026-05-01");
    expect(summary.requests).toBe(4);
    expect(summary.rows).toBe(7);
    expect(summary.collections.find((c) => c.collection === "Units")).toMatchObject({ requests: 2, refused: 1 });
  });

  it("isolates a token of another country from the project", async () => {
    const w = world();
    const otherCountry = await ensureCountry(w.db, "XG");
    const foreignProject = await makeProject(w.db, otherCountry);
    const foreignAdmin = await makeUser(w.db, otherCountry, { roles: [{ role: "administrator" }] });
    const foreign = await createFeedToken(w.db, ctxOf(foreignAdmin.user), { projectId: foreignProject.id, label: "Elsewhere" }, deps.now);
    expect((await get("Aggregates", { token: foreign.token })).status).toBe(404);
    // A country administrator cannot issue a token on a project of another country.
    await expect(createFeedToken(w.db, w.admin, { projectId: foreignProject.id, label: "x" }, deps.now)).rejects.toMatchObject({ status: 404 });
  });
});
