import { sql } from "drizzle-orm";
import type { Db, Executor } from "@mdp/db";
import type { Grain, IndicatorDefinition } from "@mdp/shared";
import { buildFactSelect, type IndicatorSpec } from "./metrics";
import { addDays, parseDay, periodEnd, periodsOf } from "./periods";
import { dateArray, FEED_SOURCE, PRODUCTION_SOURCE, rel, rows, type SourceRelations } from "./source";

/**
 * Incremental computation of the aggregate tables (R-NF-7, BE-21).
 *
 * Strategy: the unit of recomputation is (project, indicator, observation day). A watermark on the observations'
 * `updated_at` finds the days that contain a new or changed record (or a lot whose state changed); those days
 * are deleted and rewritten from the observations, and the week and month rows that contain them are rebuilt by
 * rolling up the daily rows (all measures are additive, so the roll-up is exact). A page load never computes.
 *
 * A record that moves to another day (or project, or form, or stops being usable) changes two days: the new one is
 * found from its row, the old one from analytics_moved_days, written by a trigger on submissions (migration 0087) and
 * returned by analytics_dirty_days. The nightly reconcile (rebuildProject) stays as a safety net.
 */

export interface RefreshOptions {
  src?: SourceRelations;
  /** Safety margin subtracted from the watermark to absorb transactions that commit late. */
  overlapMinutes?: number;
}

export interface RefreshResult {
  projectId: string;
  skipped: "locked" | "no_indicators" | null;
  indicators: number;
  rebuilt: string[];
  incremental: string[];
  daysRecomputed: number;
  rowsWritten: number;
  watermark: string | null;
}

interface IndicatorRow {
  id: string;
  project_id: string;
  form_key: string | null;
  definition: IndicatorDefinition;
  version: number;
  rebuild_pending: boolean;
}

const WATERMARK_KEY = "watermark";

function spec(r: IndicatorRow): IndicatorSpec {
  return { id: r.id, projectId: r.project_id, formKey: r.form_key, definition: r.definition };
}

export { FEED_SOURCE, PRODUCTION_SOURCE };

/** Inserts the daily rows of an indicator, restricted to `days` (all days when omitted). Returns rows written. */
async function writeDailyRows(tx: Executor, src: SourceRelations, ind: IndicatorRow, days?: readonly string[]): Promise<number> {
  const select = buildFactSelect({ src, indicator: spec(ind), grain: "day", days });
  const res = await tx.execute(sql`
    INSERT INTO indicator_aggregates
      (project_id, indicator_id, grain, period_start, unit_level, unit_id, site_id, state, category, value, denominator, n_records)
    SELECT project_id, indicator_id, grain, period_start, unit_level, unit_id, site_id, state, category, value, denominator, n_records
    FROM (${select}) f`);
  return res.rowCount ?? 0;
}

/** Rebuilds week or month rows from the daily rows for the given periods (all periods when omitted). */
async function rollup(tx: Executor, ind: IndicatorRow, grain: Exclude<Grain, "day">, starts?: readonly string[]): Promise<number> {
  const trunc = sql.raw(`'${grain}'`);
  if (starts && starts.length === 0) return 0;
  const lo = starts?.[0];
  const hi = starts ? periodEnd(starts[starts.length - 1] as string, grain) : undefined;
  const inList = starts ? sql`AND date_trunc(${trunc}, period_start)::date = ANY(${dateArray(starts)})` : sql``;
  const range = starts ? sql`AND period_start >= ${lo}::date AND period_start <= ${hi}::date` : sql``;
  await tx.execute(sql`
    DELETE FROM indicator_aggregates
    WHERE indicator_id = ${ind.id}::uuid AND grain = ${grain}::text
      ${starts ? sql`AND period_start = ANY(${dateArray(starts)})` : sql``}`);
  const res = await tx.execute(sql`
    INSERT INTO indicator_aggregates
      (project_id, indicator_id, grain, period_start, unit_level, unit_id, site_id, state, category, value, denominator, n_records)
    SELECT project_id, indicator_id, ${grain}::text, date_trunc(${trunc}, period_start)::date, unit_level, unit_id, site_id,
           state, category, SUM(value), SUM(denominator), SUM(n_records)::int
    FROM indicator_aggregates
    WHERE indicator_id = ${ind.id}::uuid AND grain = 'day' ${range} ${inList}
    GROUP BY project_id, indicator_id, date_trunc(${trunc}, period_start)::date, unit_level, unit_id, site_id, state, category`);
  return res.rowCount ?? 0;
}

async function rebuildOne(tx: Executor, src: SourceRelations, ind: IndicatorRow): Promise<number> {
  await tx.execute(sql`DELETE FROM indicator_aggregates WHERE indicator_id = ${ind.id}::uuid`);
  let n = await writeDailyRows(tx, src, ind);
  n += await rollup(tx, ind, "week");
  n += await rollup(tx, ind, "month");
  return n;
}

async function recomputeDays(tx: Executor, src: SourceRelations, ind: IndicatorRow, days: string[]): Promise<number> {
  if (days.length === 0) return 0;
  await tx.execute(sql`DELETE FROM indicator_aggregates WHERE indicator_id = ${ind.id}::uuid AND grain = 'day' AND period_start = ANY(${dateArray(days)})`);
  let n = await writeDailyRows(tx, src, ind, days);
  n += await rollup(tx, ind, "week", periodsOf(days, "week"));
  n += await rollup(tx, ind, "month", periodsOf(days, "month"));
  return n;
}

async function refreshInTx(tx: Executor, projectId: string, opts: Required<RefreshOptions>): Promise<RefreshResult> {
  const result: RefreshResult = { projectId, skipped: null, indicators: 0, rebuilt: [], incremental: [], daysRecomputed: 0, rowsWritten: 0, watermark: null };
  const [lock] = await rows<{ ok: boolean }>(tx, sql`SELECT pg_try_advisory_xact_lock(hashtext(${"analytics:" + projectId})) AS ok`);
  if (!lock?.ok) return { ...result, skipped: "locked" };

  const indicators = await rows<IndicatorRow>(
    tx,
    sql`SELECT id, project_id, form_key, definition, version, rebuild_pending FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active'`,
  );
  result.indicators = indicators.length;
  if (indicators.length === 0) return { ...result, skipped: "no_indicators" };

  const [{ now } = { now: "" }] = await rows<{ now: string }>(tx, sql`SELECT clock_timestamp()::text AS now`);
  const [wmRow] = await rows<{ value: { at?: string } }>(tx, sql`SELECT value FROM analytics_state WHERE project_id = ${projectId}::uuid AND key = ${WATERMARK_KEY}`);
  const watermark = wmRow?.value?.at ?? null;

  // Days touched since the watermark, per form.
  let dirty: { day: string; form_key: string }[] = [];
  const needIncremental = indicators.filter((i) => !i.rebuild_pending);
  if (watermark && needIncremental.length) {
    const since = sql`${watermark}::timestamptz - make_interval(mins => ${opts.overlapMinutes}::int)`;
    dirty = await rows<{ day: string; form_key: string }>(
      tx,
      opts.src.dirtyDays
        ? sql`SELECT d.day::text AS day, d.form_key FROM ${rel(opts.src.dirtyDays)}(${projectId}::uuid, ${since}) d`
        : sql`SELECT DISTINCT o.observed_on::text AS day, o.form_key FROM ${rel(opts.src.observations)} o
              WHERE o.project_id = ${projectId}::uuid AND o.updated_at >= ${since}`,
    );
  }

  for (const ind of indicators) {
    let changed = false;
    if (ind.rebuild_pending || !watermark) {
      result.rowsWritten += await rebuildOne(tx, opts.src, ind);
      result.rebuilt.push(ind.id);
      changed = true;
      await recordFullRebuild(tx, ind);
      continue;
    }
    const days = [...new Set(dirty.filter((d) => !ind.form_key || d.form_key === ind.form_key).map((d) => d.day))].sort();
    if (days.length) {
      result.rowsWritten += await recomputeDays(tx, opts.src, ind, days);
      result.daysRecomputed += days.length;
      result.incremental.push(ind.id);
      changed = true;
    }
    await tx.execute(sql`
      INSERT INTO indicator_runs (indicator_id, project_id, computed_at, changed_at, definition_version)
      VALUES (${ind.id}::uuid, ${projectId}::uuid, now(), ${changed ? sql`now()` : sql`NULL`}, ${ind.version})
      ON CONFLICT (indicator_id) DO UPDATE SET computed_at = now(), definition_version = ${ind.version},
        changed_at = ${changed ? sql`now()` : sql`indicator_runs.changed_at`}`);
  }

  if (opts.src.dirtyDays) {
    // Moved days are read through the watermark (minus the overlap): two days of history is ample.
    await tx.execute(sql`DELETE FROM analytics_moved_days WHERE project_id = ${projectId}::uuid AND moved_at < now() - interval '2 days'`);
  }
  await tx.execute(sql`
    INSERT INTO analytics_state (project_id, key, value, updated_at) VALUES (${projectId}::uuid, ${WATERMARK_KEY}, ${JSON.stringify({ at: now })}::jsonb, now())
    ON CONFLICT (project_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  result.watermark = now;
  return result;
}

/**
 * Brings the aggregates of a project up to date: rebuilds the indicators flagged `rebuild_pending` and
 * incrementally refreshes the others. Safe to run concurrently (advisory lock per project).
 */
export async function refreshProject(db: Db, projectId: string, options: RefreshOptions = {}): Promise<RefreshResult> {
  const opts = { src: options.src ?? PRODUCTION_SOURCE, overlapMinutes: options.overlapMinutes ?? 5 };
  return db.transaction((tx) => refreshInTx(tx, projectId, opts));
}

async function recordFullRebuild(tx: Executor, ind: IndicatorRow): Promise<void> {
  await tx.execute(sql`UPDATE indicators SET rebuild_pending = false WHERE id = ${ind.id}::uuid AND version = ${ind.version}`);
  await tx.execute(sql`
    INSERT INTO indicator_runs (indicator_id, project_id, computed_at, changed_at, last_full_rebuild_at, definition_version)
    VALUES (${ind.id}::uuid, ${ind.project_id}::uuid, now(), now(), now(), ${ind.version})
    ON CONFLICT (indicator_id) DO UPDATE SET computed_at = now(), changed_at = now(), last_full_rebuild_at = now(), definition_version = ${ind.version}`);
}

/**
 * Full recomputation of every indicator of the project (nightly reconcile, repair after a bulk correction).
 *
 * One transaction per indicator, not one for the whole project: locks, dead rows and the size of the transaction stay
 * bounded by the largest indicator, and the screens keep reading the other indicators while one is rebuilt. Each
 * transaction waits for the project lock (the one-minute refresh holds it briefly) instead of skipping. The
 * watermark is not moved: changes committed while the rebuild runs are picked up by the next incremental refresh
 * (recomputing a day twice is harmless). A project that never had a watermark gets the start time of the rebuild.
 */
export async function rebuildProject(db: Db, projectId: string, options: RefreshOptions = {}): Promise<RefreshResult> {
  const src = options.src ?? PRODUCTION_SOURCE;
  const result: RefreshResult = { projectId, skipped: null, indicators: 0, rebuilt: [], incremental: [], daysRecomputed: 0, rowsWritten: 0, watermark: null };
  const [{ started } = { started: "" }] = await rows<{ started: string }>(db, sql`SELECT clock_timestamp()::text AS started`);
  const ids = await rows<{ id: string }>(
    db,
    sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active' ORDER BY id`,
  );
  result.indicators = ids.length;
  if (ids.length === 0) return { ...result, skipped: "no_indicators" };

  for (const { id } of ids) {
    const written = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"analytics:" + projectId}))`);
      // Read again under the lock: the indicator may have been archived or redefined since the list was taken.
      const [ind] = await rows<IndicatorRow>(
        tx,
        sql`SELECT id, project_id, form_key, definition, version, rebuild_pending FROM indicators WHERE id = ${id}::uuid AND status = 'active'`,
      );
      if (!ind) return null;
      const n = await rebuildOne(tx, src, ind);
      await recordFullRebuild(tx, ind);
      return n;
    });
    if (written === null) continue;
    result.rowsWritten += written;
    result.rebuilt.push(id);
  }

  const wm = await db.execute(sql`
    INSERT INTO analytics_state (project_id, key, value, updated_at) VALUES (${projectId}::uuid, ${WATERMARK_KEY}, ${JSON.stringify({ at: started })}::jsonb, now())
    ON CONFLICT (project_id, key) DO NOTHING`);
  if ((wm.rowCount ?? 0) > 0) result.watermark = started;
  return result;
}

/** Projects that have at least one active indicator. */
export async function projectsWithIndicators(db: Executor): Promise<string[]> {
  const r = await rows<{ project_id: string }>(db, sql`SELECT DISTINCT project_id FROM indicators WHERE status = 'active'`);
  return r.map((x) => x.project_id);
}

// Re-exported for callers that only need the calendar helpers next to the engine.
export { addDays, parseDay };
