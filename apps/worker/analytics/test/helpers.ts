import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe } from "vitest";
import { closeDb, createDb, loadSessionUser, type Db, type SessionUser } from "@mdp/db";
import type { IndicatorDefinition, Role } from "@mdp/shared";
import { FEED_SOURCE } from "../src/source";

process.env.SECRET_KEY ??= "test-secret-key-test-secret-key-0123456789";
process.env.APP_BASE_URL ??= "http://localhost:3000";
process.env.DATABASE_URL ??= process.env.DATABASE_URL_TEST ?? "postgresql://unused";

export const TEST_URL = process.env.DATABASE_URL_TEST;
export const describeDb = describe.skipIf(!TEST_URL);
export const SRC = FEED_SOURCE;

export function openDb(): Db {
  return createDb(TEST_URL as string, { max: 6 });
}
export { closeDb };

export async function countryId(db: Db): Promise<string> {
  const r = await db.execute(sql`SELECT id FROM countries WHERE code = 'MG'`);
  return (r.rows[0] as { id: string }).id;
}

export async function makeProject(db: Db, cid: string): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`INSERT INTO projects (id, country_id, code, name) VALUES (${id}::uuid, ${cid}::uuid, ${"p-" + id.slice(0, 8)}, 'Test project')`);
  return id;
}

export async function makeUser(db: Db, cid: string, roles: { role: Role; projectId?: string | null }[]): Promise<SessionUser> {
  const id = randomUUID();
  const email = `u-${id.slice(0, 8)}@example.test`;
  await db.execute(sql`INSERT INTO users (id, country_id, email, name, auth_provider, status) VALUES (${id}::uuid, ${cid}::uuid, ${email}, ${"User " + id.slice(0, 4)}, 'oidc', 'active')`);
  for (const r of roles) {
    await db.execute(sql`INSERT INTO memberships (user_id, project_id, role) VALUES (${id}::uuid, ${r.role === "administrator" ? null : (r.projectId ?? null)}, ${r.role})`);
  }
  return (await loadSessionUser(db, id))!;
}

export interface World {
  countryId: string;
  projectId: string;
  regions: { a: string; b: string };
  districts: { a1: string; a2: string; b1: string; b2: string };
  sites: { s1: string; s2: string; s3: string };
}

/** Synthetic geography: 2 regions, 4 districts, 3 sites (s1, s2 in district a1; s3 in b1). */
export async function makeWorld(db: Db): Promise<World> {
  const cid = await countryId(db);
  const projectId = await makeProject(db, cid);
  const ids = Array.from({ length: 9 }, () => randomUUID()) as [string, string, string, string, string, string, string, string, string];
  const [ra, rb, a1, a2, b1, b2, s1, s2, s3] = ids;
  const unit = (id: string, level: string, name: string, parent: string | null) =>
    db.execute(sql`INSERT INTO analytics_feed_units (id, country_id, level, code, name, parent_id) VALUES (${id}::uuid, ${cid}::uuid, ${level}, ${name.toUpperCase()}, ${name}, ${parent}::uuid)`);
  await unit(ra, "region", "Region A", null);
  await unit(rb, "region", "Region B", null);
  await unit(a1, "district", "District A1", ra);
  await unit(a2, "district", "District A2", ra);
  await unit(b1, "district", "District B1", rb);
  await unit(b2, "district", "District B2", rb);
  const site = (id: string, name: string, unitId: string, lon: number, lat: number) =>
    db.execute(sql`INSERT INTO analytics_feed_sites (id, country_id, project_id, code, name, site_type, lon, lat, admin_unit_id) VALUES (${id}::uuid, ${cid}::uuid, ${projectId}::uuid, ${name}, ${name}, 'flow_monitoring_point', ${lon}, ${lat}, ${unitId}::uuid)`);
  await site(s1, "Site 1", a1, 46.1, -15.7);
  await site(s2, "Site 2", a1, 46.2, -15.8);
  await site(s3, "Site 3", b1, 47.5, -18.9);
  return { countryId: cid, projectId, regions: { a: ra, b: rb }, districts: { a1, a2, b1, b2 }, sites: { s1, s2, s3 } };
}

export interface ObsInput {
  day: string;
  district?: string | null;
  region?: string | null;
  commune?: string | null;
  site?: string | null;
  state?: string;
  form?: string;
  data?: Record<string, unknown>;
  updatedAt?: string;
}

export async function addObservations(db: Db, w: World, list: ObsInput[]): Promise<string[]> {
  const ids: string[] = [];
  for (const o of list) {
    const id = randomUUID();
    ids.push(id);
    const region = o.region ?? (o.district ? regionOf(w, o.district) : null);
    await db.execute(sql`
      INSERT INTO analytics_feed_observations
        (id, country_id, project_id, form_key, observed_at, observed_on, region_id, district_id, commune_id, site_id, state, data, updated_at)
      VALUES (${id}::uuid, ${w.countryId}::uuid, ${w.projectId}::uuid, ${o.form ?? "frm"}, ${o.day + "T08:00:00Z"}::timestamptz, ${o.day}::date,
        ${region}::uuid, ${o.district ?? null}::uuid, ${o.commune ?? null}::uuid, ${o.site ?? null}::uuid, ${o.state ?? "provisional"},
        ${JSON.stringify(o.data ?? {})}::jsonb, ${o.updatedAt ?? new Date().toISOString()}::timestamptz)`);
  }
  return ids;
}

function regionOf(w: World, district: string): string {
  return district === w.districts.a1 || district === w.districts.a2 ? w.regions.a : w.regions.b;
}

export async function makeIndicator(
  db: Db,
  w: World,
  code: string,
  definition: IndicatorDefinition,
  extra: { formKey?: string | null; classification?: object; display?: object; drilldownFields?: string[]; unit?: object } = {},
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO indicators (id, country_id, project_id, code, name, unit, form_key, kind, definition, classification, display, drilldown_fields)
    VALUES (${id}::uuid, ${w.countryId}::uuid, ${w.projectId}::uuid, ${code}, ${JSON.stringify({ fr: code, en: code })}::jsonb,
      ${extra.unit ? JSON.stringify(extra.unit) : null}::jsonb, ${extra.formKey ?? null}, ${definition.kind}, ${JSON.stringify(definition)}::jsonb,
      ${JSON.stringify(extra.classification ?? { method: "quantile", classes: 6 })}::jsonb, ${JSON.stringify(extra.display ?? {})}::jsonb,
      ${sql.raw(`ARRAY[${(extra.drilldownFields ?? []).map((f) => `'${f}'`).join(",")}]::text[]`)})`);
  return id;
}

export async function aggRows(db: Db, indicatorId: string, where = sql`true`) {
  const r = await db.execute(sql`
    SELECT grain, period_start::text AS period, unit_level, unit_id, site_id, state, category, value::float8 AS value, denominator::float8 AS denominator, n_records
    FROM indicator_aggregates WHERE indicator_id = ${indicatorId}::uuid AND ${where}
    ORDER BY grain, period_start, unit_level, unit_id NULLS FIRST, site_id NULLS FIRST, state, category`);
  return r.rows as {
    grain: string;
    period: string;
    unit_level: string;
    unit_id: string | null;
    site_id: string | null;
    state: string;
    category: string;
    value: number;
    denominator: number | null;
    n_records: number;
  }[];
}

/** Deterministic pseudo-random generator for reproducible synthetic data. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
