import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "@mdp/db";

/**
 * The engine reads three relations with a fixed column contract (migrations 0040 and 0045). Their names are
 * parameters so that test suites can point the engine at the analytics_feed_* tables (synthetic data).
 */
export interface SourceRelations {
  observations: string;
  units: string;
  sites: string;
  /** Optional SQL function `(project uuid, since timestamptz) -> (day, form_key)`; faster change detection than filtering the view. */
  dirtyDays?: string;
}

export const PRODUCTION_SOURCE: SourceRelations = {
  observations: "analytics_observations",
  units: "analytics_units",
  sites: "analytics_sites",
  dirtyDays: "analytics_dirty_days",
};

export const FEED_SOURCE: SourceRelations = {
  observations: "analytics_feed_observations",
  units: "analytics_feed_units",
  sites: "analytics_feed_sites",
};

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;

/** Validated relation name as raw SQL. Names come from code, never from requests; validated anyway. */
export function rel(name: string): SQL {
  if (!IDENT.test(name)) throw new Error(`Invalid relation name: ${name}`);
  return sql.raw(name);
}

/** drizzle's raw execute() returns timestamps as strings; restore Date objects for timestamp columns. */
const TS_TEXT = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:?\d{2})?|Z)?$/;

export async function rows<T = Record<string, unknown>>(db: Executor, query: SQL): Promise<T[]> {
  const res = await db.execute(query);
  for (const r of res.rows as Record<string, unknown>[]) {
    for (const k of Object.keys(r)) {
      const v = r[k];
      if (typeof v === "string" && TS_TEXT.test(v)) r[k] = new Date(/[+-]\d{2}(:?\d{2})?$|Z$/.test(v) ? v.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00") : v.replace(" ", "T") + "Z");
    }
  }
  return res.rows as T[];
}

export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export function sqlList(values: readonly SQL[]): SQL {
  return sql.join([...values], sql`, `);
}
export function textArray(values: readonly string[]): SQL {
  return values.length ? sql`ARRAY[${sqlList(values.map((v) => sql`${v}::text`))}]::text[]` : sql`ARRAY[]::text[]`;
}
export function dateArray(values: readonly string[]): SQL {
  return values.length ? sql`ARRAY[${sqlList(values.map((v) => sql`${v}::date`))}]::date[]` : sql`ARRAY[]::date[]`;
}
export function uuidArray(values: readonly string[]): SQL {
  return values.length ? sql`ARRAY[${sqlList(values.map((v) => sql`${v}::uuid`))}]::uuid[]` : sql`ARRAY[]::uuid[]`;
}
