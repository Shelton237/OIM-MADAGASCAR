import { FEED_COLLECTIONS, type FeedCollection } from "@mdp/shared";
import { fail } from "../errors";

/**
 * Minimal, read-only OData v4 surface of the validated data feed (ADR-0029): entity model, CSDL `$metadata`,
 * query options (`$filter`, `$orderby`, `$top`, `$skip`, `$count`, `$select`) and the JSON / CSV serialisation.
 * No library: the subset Power BI, Excel and generic HTTP clients need, with a tested contract
 * (docs/api/integrations.md "Validated data feed").
 */

export type EdmType = "Edm.String" | "Edm.Int32" | "Edm.Int64" | "Edm.Double" | "Edm.Boolean" | "Edm.Date" | "Edm.DateTimeOffset";

export interface EntityProperty {
  name: string;
  type: EdmType;
  nullable?: boolean;
}

export interface EntitySet {
  name: FeedCollection;
  entity: string;
  key: string;
  properties: EntityProperty[];
}

const S = (name: string, nullable = false): EntityProperty => ({ name, type: "Edm.String", nullable });
const I = (name: string, nullable = false): EntityProperty => ({ name, type: "Edm.Int32", nullable });
const D = (name: string, nullable = false): EntityProperty => ({ name, type: "Edm.Double", nullable });
const B = (name: string): EntityProperty => ({ name, type: "Edm.Boolean" });
const DATE = (name: string, nullable = false): EntityProperty => ({ name, type: "Edm.Date", nullable });
const TS = (name: string, nullable = false): EntityProperty => ({ name, type: "Edm.DateTimeOffset", nullable });

export const NAMESPACE = "Mdp.Feed";

/** The entity model, the single source of `$metadata`, the CSV header and the filter typing. */
export const ENTITY_SETS: Record<FeedCollection, EntitySet> = {
  Indicators: {
    name: "Indicators",
    entity: "Indicator",
    key: "Code",
    properties: [S("Code"), S("LabelFr"), S("LabelEn"), S("UnitFr", true), S("UnitEn", true), S("Kind"), S("Levels"), I("Decimals", true)],
  },
  Periods: {
    name: "Periods",
    entity: "Period",
    key: "Id",
    properties: [S("Id"), S("Grain"), DATE("PeriodStart"), DATE("PeriodEnd"), S("Label"), I("Year"), I("Month", true), I("Week", true)],
  },
  Units: {
    name: "Units",
    entity: "Unit",
    key: "Code",
    properties: [S("Code"), S("Name"), S("Level"), S("ParentCode", true), S("NationalCode", true), S("IomCode", true), S("Dhis2OrgUnitId", true)],
  },
  Sites: {
    name: "Sites",
    entity: "Site",
    key: "Code",
    properties: [S("Code"), S("Name"), S("Type"), S("UnitCode", true), D("Latitude"), D("Longitude"), B("Active"), S("Dhis2OrgUnitId", true)],
  },
  Aggregates: {
    name: "Aggregates",
    entity: "Aggregate",
    key: "Id",
    properties: [
      S("Id"),
      S("IndicatorCode"),
      S("Grain"),
      S("PeriodId"),
      DATE("PeriodStart"),
      DATE("PeriodEnd"),
      S("Level"),
      S("UnitCode", true),
      S("SiteCode", true),
      S("Category"),
      D("Value", true),
      D("Denominator", true),
      I("Records", true),
      B("Suppressed"),
      S("State"),
      S("BatchCodes"),
      S("BatchDigest", true),
    ],
  },
  Flows: {
    name: "Flows",
    entity: "Flow",
    key: "Id",
    properties: [
      S("Id"),
      S("IndicatorCode"),
      S("Role"),
      S("Grain"),
      S("PeriodId"),
      DATE("PeriodStart"),
      DATE("PeriodEnd"),
      S("Level"),
      S("UnitCode", true),
      S("SiteCode", true),
      S("Category"),
      S("CategoryLabelFr"),
      S("CategoryLabelEn"),
      D("Value", true),
      I("Records", true),
      B("Suppressed"),
      S("State"),
    ],
  },
  Batches: {
    name: "Batches",
    entity: "Batch",
    key: "Code",
    properties: [S("Code"), S("Name"), S("State"), DATE("PeriodStart", true), DATE("PeriodEnd", true), TS("FrozenAt", true), S("Sha256", true), I("Records")],
  },
};

export function isCollection(name: string): name is FeedCollection {
  return (FEED_COLLECTIONS as readonly string[]).includes(name);
}

export type Row = Record<string, string | number | boolean | null>;

// ------------------------------------------------------------------ $metadata (CSDL XML)

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** CSDL document of the service: entity types with their keys, one entity set per collection. Deterministic. */
export function buildMetadata(): string {
  const types = Object.values(ENTITY_SETS)
    .map(
      (set) =>
        `    <EntityType Name="${set.entity}">\n      <Key><PropertyRef Name="${set.key}"/></Key>\n` +
        set.properties.map((p) => `      <Property Name="${p.name}" Type="${p.type}" Nullable="${p.nullable ? "true" : "false"}"/>`).join("\n") +
        `\n    </EntityType>`,
    )
    .join("\n");
  const sets = Object.values(ENTITY_SETS)
    .map((set) => `      <EntitySet Name="${set.name}" EntityType="${NAMESPACE}.${set.entity}"/>`)
    .join("\n");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">\n` +
    `  <edmx:DataServices>\n` +
    `    <Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="${esc(NAMESPACE)}">\n` +
    `${types}\n` +
    `    <EntityContainer Name="Container">\n${sets}\n    </EntityContainer>\n` +
    `    </Schema>\n  </edmx:DataServices>\n</edmx:Edmx>\n`
  );
}

/** Service document: the list of collections (OData JSON format). */
export function buildServiceDocument(baseUrl: string, collections: readonly FeedCollection[]): string {
  return JSON.stringify({
    "@odata.context": `${baseUrl}/$metadata`,
    value: collections.map((name) => ({ name, kind: "EntitySet", url: name })),
  });
}

// ------------------------------------------------------------------ query options

export type Op = "eq" | "ne" | "gt" | "ge" | "lt" | "le";
export interface FilterClause {
  property: string;
  op: Op;
  value: string | number | boolean | null;
}

export interface QueryOptions {
  filter: FilterClause[];
  orderBy: { property: string; desc: boolean }[];
  top: number | null;
  skip: number;
  count: boolean;
  select: string[] | null;
}

const OPS: readonly Op[] = ["eq", "ne", "gt", "ge", "lt", "le"];
const CLAUSE = /^([A-Za-z_][A-Za-z0-9_]*)\s+(eq|ne|gt|ge|lt|le)\s+(.+)$/;

function badFilter(detail: string): never {
  throw fail("invalid_filter", "validation_failed", `Unsupported $filter: ${detail}`);
}

/** Splits a filter on top-level ` and ` (string literals may contain the word). */
function splitAnd(expr: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inString = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === "'") {
      if (inString && expr[i + 1] === "'") {
        cur += "''";
        i++;
        continue;
      }
      inString = !inString;
    }
    if (!inString && /\s/.test(ch) && /^and\s/i.test(expr.slice(i + 1))) {
      out.push(cur.trim());
      cur = "";
      i += 4;
      continue;
    }
    cur += ch;
  }
  if (inString) badFilter("unterminated string literal");
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseLiteral(raw: string, type: EdmType): string | number | boolean | null {
  const v = raw.trim();
  if (v === "null") return null;
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) badFilter("unterminated string literal");
    const inner = v.slice(1, -1);
    if (inner.replace(/''/g, "").includes("'")) badFilter(`literal ${v}`);
    const s = inner.replace(/''/g, "'");
    if (type === "Edm.String" || type === "Edm.Date" || type === "Edm.DateTimeOffset") return s;
    badFilter(`a string literal cannot be compared with ${type}`);
  }
  if (v === "true" || v === "false") {
    if (type !== "Edm.Boolean") badFilter(`a boolean cannot be compared with ${type}`);
    return v === "true";
  }
  if (/^-?\d+(\.\d+)?$/.test(v)) {
    if (type === "Edm.String") return v;
    if (type === "Edm.Date" || type === "Edm.DateTimeOffset" || type === "Edm.Boolean") badFilter(`a number cannot be compared with ${type}`);
    return Number(v);
  }
  // Unquoted date (OData allows 2026-03-01 for Edm.Date).
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v) && (type === "Edm.Date" || type === "Edm.DateTimeOffset" || type === "Edm.String")) return v;
  badFilter(`literal ${v}`);
}

/**
 * `$filter`: conjunctions of `Property op literal` (eq, ne, gt, ge, lt, le). Anything else (or, not, functions,
 * parentheses) answers 422 `invalid_filter`: Power BI folds these comparisons and fetches the rest itself.
 */
export function parseFilter(expr: string | null, set: EntitySet): FilterClause[] {
  if (!expr || !expr.trim()) return [];
  if (expr.length > 2000) badFilter("expression too long");
  return splitAnd(expr).map((clause) => {
    const m = CLAUSE.exec(clause);
    if (!m) badFilter(`clause "${clause}"`);
    const prop = set.properties.find((p) => p.name.toLowerCase() === m[1]!.toLowerCase());
    if (!prop) badFilter(`unknown property ${m[1]}`);
    const op = m[2] as Op;
    if (!OPS.includes(op)) badFilter(`operator ${op}`);
    return { property: prop.name, op, value: parseLiteral(m[3]!, prop.type) };
  });
}

export function parseQueryOptions(params: URLSearchParams, set: EntitySet, maxTop: number): QueryOptions {
  const num = (name: string, def: number | null, max: number): number | null => {
    const raw = params.get(name);
    if (raw === null || raw === "") return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw fail("invalid_query", "validation_failed", `${name} must be a non-negative integer`);
    return Math.min(n, max);
  };
  const orderBy = (params.get("$orderby") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const [name, dir] = part.split(/\s+/);
      const prop = set.properties.find((p) => p.name.toLowerCase() === (name ?? "").toLowerCase());
      if (!prop) throw fail("invalid_query", "validation_failed", `Unknown $orderby property ${name}`);
      if (dir && dir !== "asc" && dir !== "desc") throw fail("invalid_query", "validation_failed", `Unknown $orderby direction ${dir}`);
      return { property: prop.name, desc: dir === "desc" };
    });
  const selectRaw = params.get("$select");
  const select = selectRaw
    ? selectRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => {
          const prop = set.properties.find((p) => p.name.toLowerCase() === name.toLowerCase());
          if (!prop) throw fail("invalid_query", "validation_failed", `Unknown $select property ${name}`);
          return prop.name;
        })
    : null;
  const countRaw = params.get("$count");
  if (countRaw !== null && countRaw !== "true" && countRaw !== "false") throw fail("invalid_query", "validation_failed", "$count must be true or false");
  for (const key of params.keys()) {
    if (key.startsWith("$") && !["$filter", "$orderby", "$top", "$skip", "$count", "$select", "$format"].includes(key)) {
      throw fail("invalid_query", "validation_failed", `Unsupported query option ${key}`);
    }
  }
  return {
    filter: parseFilter(params.get("$filter"), set),
    orderBy,
    top: num("$top", null, maxTop),
    skip: num("$skip", 0, Number.MAX_SAFE_INTEGER) ?? 0,
    count: countRaw === "true",
    select,
  };
}

// ------------------------------------------------------------------ in-memory evaluation

function compare(a: string | number | boolean | null, b: string | number | boolean | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function matches(row: Row, clauses: readonly FilterClause[]): boolean {
  for (const c of clauses) {
    const v = row[c.property] ?? null;
    if (c.op === "eq" && !(compare(v, c.value) === 0)) return false;
    if (c.op === "ne" && !(compare(v, c.value) !== 0)) return false;
    if (c.value === null && c.op !== "eq" && c.op !== "ne") return false;
    if (v === null && c.op !== "eq" && c.op !== "ne") return false;
    if (c.op === "gt" && !(compare(v, c.value) > 0)) return false;
    if (c.op === "ge" && !(compare(v, c.value) >= 0)) return false;
    if (c.op === "lt" && !(compare(v, c.value) < 0)) return false;
    if (c.op === "le" && !(compare(v, c.value) <= 0)) return false;
  }
  return true;
}

export interface Page {
  rows: Row[];
  total: number;
  /** `$skip` of the next page when the page was cut by `$top` (or the server limit). */
  nextSkip: number | null;
}

/** Filters, orders and pages rows in memory (collections are project-sized: thousands of aggregate rows). */
export function applyQuery(all: readonly Row[], q: QueryOptions, pageSize: number): Page {
  let rows = all.filter((r) => matches(r, q.filter));
  if (q.orderBy.length) {
    rows = [...rows].sort((a, b) => {
      for (const o of q.orderBy) {
        const c = compare(a[o.property] ?? null, b[o.property] ?? null);
        if (c !== 0) return o.desc ? -c : c;
      }
      return 0;
    });
  }
  const total = rows.length;
  const limit = Math.min(q.top ?? pageSize, pageSize);
  const page = rows.slice(q.skip, q.skip + limit);
  const nextSkip = q.skip + limit < total ? q.skip + limit : null;
  const projected = q.select ? page.map((r) => Object.fromEntries((q.select as string[]).map((k) => [k, r[k] ?? null]))) : page;
  return { rows: projected, total, nextSkip };
}

// ------------------------------------------------------------------ serialisation

export interface JsonEnvelope {
  "@odata.context": string;
  "@odata.count"?: number;
  value: Row[];
  "@odata.nextLink"?: string;
}

export function feedJson(p: { baseUrl: string; collection: FeedCollection; page: Page; count: boolean; requestUrl: URL }): string {
  const body: JsonEnvelope = { "@odata.context": `${p.baseUrl}/$metadata#${p.collection}`, value: p.page.rows };
  if (p.count) body["@odata.count"] = p.page.total;
  if (p.page.nextSkip !== null) {
    const next = new URL(p.requestUrl.toString());
    next.searchParams.set("$skip", String(p.page.nextSkip));
    // The key never travels in a link the client may store or share.
    next.searchParams.delete("key");
    body["@odata.nextLink"] = next.toString();
  }
  return JSON.stringify(body);
}

/** RFC 4180 CSV, UTF-8 with BOM (Excel), formula-neutralised cells, ISO dates and dot decimals. */
export function feedCsv(rows: readonly Row[], set: EntitySet, select: string[] | null): string {
  const columns = select ?? set.properties.map((p) => p.name);
  const cell = (v: string | number | boolean | null): string => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    if (typeof v === "boolean") return v ? "true" : "false";
    let s = v;
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c] ?? null)).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
