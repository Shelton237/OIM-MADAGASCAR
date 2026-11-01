import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { describe } from "vitest";
import { closeDb, countries, createDb, loadSessionUser, memberships, projects, users, type Db, type RequestContext, type SessionUser } from "@mdp/db";
import type { IngestionAlertJob } from "@mdp/shared";
import { KoboClient } from "../src/kobo";
import type { KoboContent } from "../src/kobo";
import type { JobSender } from "../src/queue";

process.env.SECRET_KEY ??= "test-secret-key-test-secret-key-0123456789";
process.env.APP_BASE_URL ??= "http://localhost:3000";
process.env.DATABASE_URL ??= process.env.DATABASE_URL_TEST ?? "postgresql://unused";
// The simulated KoBo server listens on http://127.0.0.1: allowed through the outbound guard for the tests only (ADR-0022).
process.env.ALLOW_INSECURE_OUTBOUND ??= "true";
process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS ??= "127.0.0.1,localhost";

export const TEST_URL = process.env.DATABASE_URL_TEST;
export const describeDb = describe.skipIf(!TEST_URL);
export const openDb = (): Db => createDb(TEST_URL as string, { max: 6 });
export { closeDb };

export async function ensureCountry(db: Db, code: string): Promise<string> {
  await db.insert(countries).values({ code, name: `Test ${code}` }).onConflictDoNothing();
  const [row] = await db.select().from(countries).where(eq(countries.code, code));
  return row!.id;
}

export async function makeProject(db: Db, countryId: string) {
  const [row] = await db.insert(projects).values({ countryId, code: `p-${randomUUID().slice(0, 8)}`, name: "Synthetic project" }).returning();
  return row!;
}

export async function makeAdmin(db: Db, countryId: string): Promise<SessionUser> {
  const email = `admin-${randomUUID().slice(0, 8)}@example.test`;
  const [u] = await db.insert(users).values({ countryId, email, name: "Admin", passwordHash: "x", passwordChangedAt: new Date() }).returning();
  await db.insert(memberships).values({ userId: u!.id, role: "administrator", projectId: null });
  return (await loadSessionUser(db, u!.id))!;
}

export const ctxOf = (actor: SessionUser): RequestContext => ({ actor, ip: "203.0.113.9", requestId: "test" });

/** Collects alerts instead of queueing them. */
export function alertCollector() {
  const alerts: IngestionAlertJob[] = [];
  return { alerts, sink: async (a: IngestionAlertJob) => void alerts.push(a) };
}

export function fakeSender() {
  const sent: { name: string; data: Record<string, unknown>; singletonKey?: string; priority?: number }[] = [];
  const queued = new Set<string>();
  const sender: JobSender = {
    async send(name, data, options) {
      if (options?.singletonKey) {
        if (queued.has(options.singletonKey)) return null;
        queued.add(options.singletonKey);
      }
      sent.push({
        name, data: data as Record<string, unknown>,
        ...(options?.singletonKey ? { singletonKey: options.singletonKey } : {}),
        ...(options?.priority !== undefined ? { priority: options.priority } : {}),
      });
      return randomUUID();
    },
  };
  return { sent, sender };
}

// ---- Simulated KoBo server ------------------------------------------------------------------------------------

export interface MockAsset {
  uid: string;
  name: string;
  deployedVersion: string;
  content: KoboContent;
  versions: Record<string, KoboContent>;
}

export interface MockKobo {
  url: string;
  token: string;
  assets: Map<string, MockAsset>;
  submissions: Map<string, Record<string, unknown>[]>;
  requests: { path: string; auth: string | undefined }[];
  /** When set, every call answers with this status. */
  failWith: number | null;
  /** Per asset uid: every call about that asset (detail, versions, data) answers with this status. */
  failAsset: Map<string, number>;
  pageSize: number;
  close(): Promise<void>;
  client(): KoboClient;
}

export const SURVEY_V1: KoboContent = {
  translations: ["Français (fr)", "English (en)"],
  survey: [
    { type: "start", name: "start" },
    { type: "end", name: "end" },
    { type: "begin_group", name: "lieu", label: ["Lieu", "Place"] },
    { type: "select_one", name: "region", select_from_list_name: "regions", label: ["Région", "Region"], required: true },
    { type: "text", name: "district", label: ["District", "District"] },
    { type: "text", name: "commune", label: ["Commune", "Commune"] },
    { type: "end_group" },
    { type: "integer", name: "personnes", label: ["Nombre de personnes", "People"] },
    { type: "select_one", name: "sexe", select_from_list_name: "sexes", label: ["Sexe", "Sex"] },
    { type: "begin_repeat", name: "menage", label: ["Ménage", "Household"] },
    { type: "integer", name: "age", label: ["Âge", "Age"] },
    { type: "end_repeat" },
    { type: "geopoint", name: "gps", label: ["GPS", "GPS"] },
  ],
  choices: [
    { list_name: "regions", name: "analamanga", label: ["Analamanga", "Analamanga"] },
    { list_name: "regions", name: "atsimo_andrefana", label: ["Atsimo-Andrefana", "Atsimo-Andrefana"] },
    { list_name: "sexes", name: "f", label: ["Femme", "Female"] },
    { list_name: "sexes", name: "m", label: ["Homme", "Male"] },
  ],
};

/** Version 2: `personnes` becomes text, `ethnie` is added, `age` repeat removed. */
export const SURVEY_V2: KoboContent = {
  ...SURVEY_V1,
  survey: [
    ...(SURVEY_V1.survey ?? []).filter((r) => r.name !== "personnes" && r.name !== "age" && r.type !== "begin_repeat" && r.type !== "end_repeat"),
    { type: "text", name: "personnes", label: ["Nombre de personnes", "People"] },
    { type: "text", name: "ethnie", label: ["Ethnie", "Ethnicity"] },
  ],
};

export async function startMockKobo(): Promise<MockKobo> {
  const token = `tok-${randomUUID()}`;
  const state: MockKobo = {
    url: "",
    token,
    assets: new Map(),
    submissions: new Map(),
    requests: [],
    failWith: null,
    failAsset: new Map(),
    pageSize: 2,
    close: async () => undefined,
    client: () => new KoboClient({ baseUrl: state.url, token }),
  };
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    state.requests.push({ path: u.pathname + u.search, auth: req.headers.authorization });
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    if (state.failWith) return send(state.failWith, { detail: "forced" });
    if (req.headers.authorization !== `Token ${token}`) return send(401, { detail: "Invalid token" });
    const p = u.pathname.replace(/\/$/, "");
    const assetFailure = /^\/api\/v2\/assets\/([^/]+)/.exec(p)?.[1];
    if (assetFailure && state.failAsset.has(assetFailure)) return send(state.failAsset.get(assetFailure)!, { detail: "forced for this asset" });
    if (p === "/api/v2/assets") {
      const results = [...state.assets.values()].map((a) => ({ uid: a.uid, name: a.name, asset_type: "survey", has_deployment: true, deployment__active: true, deployed_version_id: a.deployedVersion }));
      return send(200, { count: results.length, next: null, previous: null, results });
    }
    let m = /^\/api\/v2\/assets\/([^/]+)\/versions\/([^/]+)$/.exec(p);
    if (m) {
      const a = state.assets.get(m[1] as string);
      const c = a?.versions[m[2] as string];
      return a && c ? send(200, { uid: m[2], content: c, date_deployed: "2026-01-01T00:00:00Z" }) : send(404, { detail: "Not found" });
    }
    m = /^\/api\/v2\/assets\/([^/]+)\/data$/.exec(p);
    if (m) {
      const all = state.submissions.get(m[1] as string);
      if (!all) return send(404, { detail: "Not found" });
      // Subset of the KoBo data API: sort on one field, `$gt` on _submission_time, `$in` on _uuid, `fields` projection.
      const sort = JSON.parse(u.searchParams.get("sort") ?? '{"_submission_time":1}') as Record<string, number>;
      const [sortKey, dir] = Object.entries(sort)[0] ?? ["_submission_time", 1];
      let rows = [...all].sort((a, b) => (String(a[sortKey]).localeCompare(String(b[sortKey]), undefined, { numeric: true })) * (dir === -1 ? -1 : 1));
      const q = u.searchParams.get("query");
      if (q) {
        const query = JSON.parse(q) as { _submission_time?: { $gt?: string }; _uuid?: { $in?: string[] } };
        const gt = query._submission_time?.$gt;
        if (gt) rows = rows.filter((r) => new Date(`${r._submission_time}Z`).getTime() > new Date(gt).getTime());
        const uuids = query._uuid?.$in;
        if (uuids) rows = rows.filter((r) => uuids.includes(String(r._uuid)));
      }
      const fields = u.searchParams.get("fields");
      if (fields) {
        const keep = JSON.parse(fields) as string[];
        rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.includes(k))));
      }
      const start = Number(u.searchParams.get("start") ?? 0);
      const limit = Math.min(Number(u.searchParams.get("limit") ?? state.pageSize), state.pageSize);
      const page = rows.slice(start, start + limit);
      const next = start + limit < rows.length ? `${state.url}${u.pathname}?${new URLSearchParams({ ...Object.fromEntries(u.searchParams), start: String(start + limit) })}` : null;
      return send(200, { count: rows.length, next, previous: null, results: page });
    }
    m = /^\/api\/v2\/assets\/([^/]+)$/.exec(p);
    if (m) {
      const a = state.assets.get(m[1] as string);
      return a ? send(200, { uid: a.uid, name: a.name, asset_type: "survey", has_deployment: true, deployed_version_id: a.deployedVersion, version_id: a.deployedVersion, content: a.content, date_modified: "2026-02-01T00:00:00Z" }) : send(404, { detail: "Not found" });
    }
    return send(404, { detail: "Not found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}

export function addAsset(kobo: MockKobo, uid: string, name = "Mobility survey"): MockAsset {
  const asset: MockAsset = { uid, name, deployedVersion: "v1", content: SURVEY_V1, versions: { v1: SURVEY_V1 } };
  kobo.assets.set(uid, asset);
  kobo.submissions.set(uid, []);
  return asset;
}

export function deployV2(asset: MockAsset): void {
  asset.deployedVersion = "v2";
  asset.content = SURVEY_V2;
  asset.versions.v2 = SURVEY_V2;
}

let seq = 0;
/** A synthetic KoBo submission; `_submission_time` increases with each call. */
export function submission(assetUid: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  seq++;
  const t = new Date(Date.UTC(2026, 2, 1, 8, 0, seq));
  return {
    _id: 1000 + seq,
    _uuid: randomUUID(),
    _xform_id_string: assetUid,
    __version__: "v1",
    _submission_time: t.toISOString().slice(0, 19),
    _submitted_by: "collector1",
    start: "2026-03-01T10:00:00.000+03:00",
    end: "2026-03-01T10:20:00.000+03:00",
    "lieu/region": "analamanga",
    "lieu/district": "Antananarivo Renivohitra",
    "lieu/commune": "Ambohimanarina",
    personnes: 3,
    sexe: "f",
    ...overrides,
  };
}

/** Synthetic reference: Analamanga > Antananarivo Renivohitra > Ambohimanarina, plus one other commune with the same name elsewhere. */
export async function seedReference(db: Db, countryId: string) {
  const ids: Record<string, string> = {};
  const ins = async (key: string, level: string, name: string, parent: string | null, extra: { national?: string; iom?: string; dhis2?: string } = {}) => {
    const r = await db.execute<{ id: string }>(sql`INSERT INTO admin_units (country_id, level, parent_id, name, name_key, national_code, iom_code, dhis2_org_unit_id)
      VALUES (${countryId}, ${level}, ${parent}, ${name}, ${name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()},
              ${extra.national ?? null}, ${extra.iom ?? null}, ${extra.dhis2 ?? null}) RETURNING id`);
    ids[key] = r.rows[0]!.id;
  };
  await ins("analamanga", "region", "Analamanga", null, { national: "R11", iom: "MG-DTM-11", dhis2: "DHIS2REG0001" });
  await ins("atsimo", "region", "Atsimo-Andrefana", null, { national: "R62" });
  await ins("tana", "district", "Antananarivo Renivohitra", ids.analamanga!, { national: "D1101" });
  await ins("ambovombe", "district", "Ambovombe Androy", ids.atsimo!, { national: "D6201" });
  await ins("ambohimanarina", "commune", "Ambohimanarina", ids.tana!, { national: "C110101" });
  await ins("sameName", "commune", "Ambohimanarina", ids.ambovombe!, { national: "C620101" });
  return ids;
}

export function squareGeometry(lonMin: number, latMin: number, lonMax: number, latMax: number) {
  return { type: "Polygon", coordinates: [[[lonMin, latMin], [lonMax, latMin], [lonMax, latMax], [lonMin, latMax], [lonMin, latMin]]] };
}
