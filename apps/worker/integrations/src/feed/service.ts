import { eq, or } from "drizzle-orm";
import { projects, ServiceError, type Db, type FeedTokenRow } from "@mdp/db";
import type { FeedCollection } from "@mdp/shared";
import { sha256 } from "../crypto";
import { fail } from "../errors";
import { feedPolicyOf, lastModifiedOf, loadFeedProject, readCollection, type FeedProject } from "./data";
import { applyQuery, buildMetadata, buildServiceDocument, ENTITY_SETS, isCollection, parseQueryOptions, feedCsv, feedJson, type Row } from "./odata";
import { allowedCollections, allowedLevels, authenticateFeedToken, feedRateLimit, recordFeedAccess, type AccessRecord } from "./tokens";

/**
 * HTTP handler of the validated data feed (ADR-0029): `GET /api/integrations/feed/{project}` (service document),
 * `/{project}/$metadata` and `/{project}/{Collection}` with the OData query options and `?format=csv`.
 * Framework-agnostic (Web Request / Response) so that the worker tests exercise the exact contract of the route.
 */

export interface FeedDeps {
  now: () => Date;
  /** Requests per token and minute (default 120, `FEED_RATE_LIMIT_PER_MINUTE`). */
  rateLimitPerMinute: number;
  /** Rows per page (default 5000, `FEED_PAGE_SIZE`): `$top` above it is capped and a `@odata.nextLink` is added. */
  pageSize: number;
  /** Seconds a collection is kept in memory per project and stamp (data freshness + policy; default 60, `FEED_CACHE_SECONDS`). */
  cacheSeconds: number;
}

const envInt = (name: string, def: number, min: number, max: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min && n <= max ? n : def;
};

export function feedDepsFromEnv(): FeedDeps {
  return {
    now: () => new Date(),
    rateLimitPerMinute: envInt("FEED_RATE_LIMIT_PER_MINUTE", 120, 1, 100_000),
    pageSize: envInt("FEED_PAGE_SIZE", 5000, 100, 100_000),
    cacheSeconds: envInt("FEED_CACHE_SECONDS", 60, 0, 3600),
  };
}

// ------------------------------------------------------------------ short server cache

interface CacheEntry {
  at: number;
  stamp: string;
  rows: Row[];
}
const cache = new Map<string, CacheEntry>();
const CACHE_MAX = 200;

/** Drops the cached collections (tests, or after a change that must be visible at once). */
export function clearFeedCache(): void {
  cache.clear();
}

async function cachedRows(db: Db, p: FeedProject, collection: FeedCollection, stamp: string, deps: FeedDeps): Promise<Row[]> {
  const key = `${p.id}|${collection}`;
  const hit = cache.get(key);
  const now = deps.now().getTime();
  if (hit && hit.stamp === stamp && now - hit.at < deps.cacheSeconds * 1000) return hit.rows;
  const rows = await readCollection(db, p, collection);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: now, stamp, rows });
  return rows;
}

// ------------------------------------------------------------------ helpers

function presentedToken(req: Request, url: URL): { token: string | null; viaUrl: boolean } {
  const auth = req.headers.get("authorization");
  if (auth) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return { token: m ? m[1]!.trim() : "", viaUrl: false };
  }
  const key = url.searchParams.get("key");
  return { token: key ? key.trim() : null, viaUrl: Boolean(key) };
}

function errorBody(code: string, message: string): string {
  return JSON.stringify({ error: { code, message } });
}

function errorResponse(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return new Response(errorBody(code, message), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers },
  });
}

function wantsCsv(req: Request, url: URL): boolean {
  const f = (url.searchParams.get("format") ?? url.searchParams.get("$format") ?? "").toLowerCase();
  if (f === "csv" || f === "text/csv") return true;
  if (f === "json" || f === "application/json") return false;
  const accept = req.headers.get("accept") ?? "";
  return /text\/csv/i.test(accept) && !/application\/json/i.test(accept);
}

/** `from`/`to` of the request for the journal: PeriodStart / PeriodEnd bounds of `$filter`, or the plain `from` / `to` parameters. */
function periodOf(filter: { property: string; op: string; value: unknown }[], url: URL): { from?: string; to?: string } | null {
  const out: { from?: string; to?: string } = {};
  for (const c of filter) {
    if (c.property === "PeriodStart" && (c.op === "ge" || c.op === "gt" || c.op === "eq") && typeof c.value === "string") out.from = c.value;
    if (c.property === "PeriodEnd" && (c.op === "le" || c.op === "lt" || c.op === "eq") && typeof c.value === "string") out.to = c.value;
    if (c.property === "PeriodStart" && (c.op === "le" || c.op === "lt") && typeof c.value === "string") out.to = out.to ?? c.value;
  }
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (from) out.from = from;
  if (to) out.to = to;
  return Object.keys(out).length ? out : null;
}

async function resolveProjectId(db: Db, ref: string): Promise<string | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const [p] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(isUuid ? or(eq(projects.id, ref), eq(projects.code, ref)) : eq(projects.code, ref));
  return p?.id ?? null;
}

const levelProperty: Partial<Record<FeedCollection, string>> = { Aggregates: "Level", Flows: "Level", Units: "Level" };

/** Rows outside the levels of the token are never serialised; `Sites` disappears when the site level is not granted. */
function restrictLevels(collection: FeedCollection, rows: Row[], levels: readonly string[]): Row[] {
  if (collection === "Sites") return levels.includes("site") ? rows : [];
  const prop = levelProperty[collection];
  if (!prop || levels.length === 5) return rows;
  return rows.filter((r) => levels.includes(String(r[prop])));
}

// ------------------------------------------------------------------ handler

export interface FeedParams {
  /** Project id or code of the URL. */
  project: string;
  /** `$metadata`, a collection name, or undefined for the service document. */
  collection?: string;
  /** Client address for the journal (hashed nowhere else; never returned). */
  ip?: string | null;
}

export async function serveFeed(db: Db, req: Request, params: FeedParams, deps: FeedDeps = feedDepsFromEnv()): Promise<Response> {
  const started = deps.now().getTime();
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "HEAD") return errorResponse(405, "method_not_allowed", "The feed is read-only", { allow: "GET, HEAD" });

  const presented = presentedToken(req, url);
  const auth = await authenticateFeedToken(db, presented.token, presented.viaUrl, deps.now);
  const collectionName = params.collection ?? "";
  const log = async (token: FeedTokenRow, status: number, rowCount: number, format: AccessRecord["format"], period: AccessRecord["period"] = null) =>
    recordFeedAccess(
      db,
      { token, collection: collectionName || "$service", format, period, status, rowCount, durationMs: Math.max(0, deps.now().getTime() - started), ip: params.ip ?? null },
      deps.now,
    );

  if (!auth.ok) {
    const messages = { missing: "A feed token is required", invalid: "Unknown feed token", revoked: "This feed token was revoked", expired: "This feed token has expired" };
    if (auth.row) await log(auth.row, 401, 0, "json");
    return errorResponse(401, `token_${auth.reason}`, messages[auth.reason], { "www-authenticate": 'Bearer realm="mdp-feed"' });
  }
  const { row: token, scope } = auth.token;

  // Project isolation: a token only ever answers for its own project, whatever the URL names.
  const projectId = await resolveProjectId(db, params.project);
  if (!projectId || projectId !== token.projectId) {
    await log(token, 404, 0, "json");
    return errorResponse(404, "not_found", "Project not found");
  }

  const limit = await feedRateLimit(db, token.id, deps.rateLimitPerMinute);
  if (!limit.allowed) {
    await log(token, 429, 0, "json");
    return errorResponse(429, "rate_limited", "Too many requests for this token", { "retry-after": String(limit.retryAfterSeconds) });
  }

  const project = await loadFeedProject(db, projectId);
  if (!project) {
    await log(token, 404, 0, "json");
    return errorResponse(404, "not_found", "Project not found");
  }
  // Root of the service (the project path without the collection), whether or not the client encoded "$".
  const path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
  const baseUrl = `${url.origin}${collectionName && path.endsWith(`/${collectionName}`) ? path.slice(0, -collectionName.length - 1) : path}`;
  const collections = allowedCollections(scope);
  const levels = allowedLevels(scope);

  try {
    if (!collectionName) {
      const body = buildServiceDocument(baseUrl, collections);
      await log(token, 200, 0, "service");
      return new Response(body, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "odata-version": "4.0", "cache-control": "private, max-age=60", "x-content-type-options": "nosniff" } });
    }
    if (collectionName === "$metadata") {
      const body = buildMetadata();
      await log(token, 200, 0, "metadata");
      return new Response(req.method === "HEAD" ? null : body, { status: 200, headers: { "content-type": "application/xml; charset=utf-8", "odata-version": "4.0", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
    }
    if (!isCollection(collectionName)) throw new ServiceError("not_found", `Unknown collection ${collectionName}`);
    if (!collections.includes(collectionName)) throw fail("scope_denied", "forbidden", `This token may not read ${collectionName}`);

    const set = ENTITY_SETS[collectionName];
    const options = parseQueryOptions(url.searchParams, set, deps.pageSize);
    const csv = wantsCsv(req, url);
    const period = periodOf(options.filter, url);

    const lastModified = await lastModifiedOf(db, project);
    // Data freshness and confidentiality policy (SEC-04): either one changing gives a new ETag and a cache miss.
    const stamp = `${lastModified.toISOString()}|${sha256(feedPolicyOf(project)).slice(0, 16)}`;
    const variant = sha256([project.id, collectionName, stamp, levels.join(","), csv ? "csv" : "json", url.search].join("|")).slice(0, 32);
    const etag = `"${variant}"`;
    const common = {
      etag,
      "last-modified": lastModified.toUTCString(),
      "cache-control": "private, max-age=60",
      "odata-version": "4.0",
      vary: "Authorization, Accept",
      "x-content-type-options": "nosniff",
    };
    const ifNoneMatch = req.headers.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
      await log(token, 304, 0, csv ? "csv" : "json", period);
      return new Response(null, { status: 304, headers: common });
    }

    const all = restrictLevels(collectionName, await cachedRows(db, project, collectionName, stamp, deps), levels);
    const page = applyQuery(all, options, deps.pageSize);
    if (csv) {
      const body = feedCsv(page.rows, set, options.select);
      await log(token, 200, page.rows.length, "csv", period);
      return new Response(req.method === "HEAD" ? null : body, {
        status: 200,
        headers: { ...common, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${project.code}-${collectionName}.csv"` },
      });
    }
    const body = feedJson({ baseUrl, collection: collectionName, page, count: options.count, requestUrl: url });
    await log(token, 200, page.rows.length, "json", period);
    return new Response(req.method === "HEAD" ? null : body, { status: 200, headers: { ...common, "content-type": "application/json; charset=utf-8" } });
  } catch (err) {
    if (err instanceof ServiceError) {
      await log(token, err.status, 0, "json");
      return errorResponse(err.status, err.code, err.message);
    }
    await log(token, 500, 0, "json");
    console.error(JSON.stringify({ level: "error", msg: "feed request failed", tokenId: token.id, err: err instanceof Error ? err.message : String(err) }));
    return errorResponse(500, "internal", "Internal error");
  }
}
