import { sql, type SQL } from "drizzle-orm";
import {
  BASE_CATEGORY,
  MISSING_CATEGORY,
  type DatasetState,
  type FilterNode,
  type Grain,
  type IndicatorDefinition,
  type MeasureSpec,
} from "@mdp/shared";
import { compileFilter, fieldJson, fieldNum, fieldText } from "./filter";
import { dateArray, rel, textArray, type SourceRelations } from "./source";

/**
 * Turns an indicator definition (configuration) into one SQL query that produces fact rows with the exact column
 * layout of `indicator_aggregates`. The same builder serves the incremental refresh (restricted to the days that
 * changed) and the ad-hoc path (field filters that pre-aggregates cannot answer).
 */

export interface IndicatorSpec {
  id: string;
  projectId: string;
  formKey: string | null;
  definition: IndicatorDefinition;
}

export interface FactSelectOptions {
  src: SourceRelations;
  indicator: IndicatorSpec;
  grain: Grain;
  /** Restrict to these observation days. */
  days?: readonly string[];
  range?: { from?: string | null; to?: string | null };
  /** Restrict to these lot states (rejected records are never counted). */
  states?: readonly DatasetState[];
  formKey?: string | null;
  fields?: FilterNode | null;
}

const O = sql.raw("o");

function periodExpr(grain: Grain): SQL {
  if (grain === "day") return sql`o.observed_on`;
  return sql`date_trunc(${sql.raw(`'${grain}'`)}, o.observed_on)::date`;
}

function baseConditions(opts: FactSelectOptions): SQL[] {
  const c: SQL[] = [sql`o.project_id = ${opts.indicator.projectId}::uuid`, sql`o.state <> 'rejected'`];
  if (opts.states) c.push(sql`o.state = ANY(${textArray(opts.states)})`);
  if (opts.indicator.formKey) c.push(sql`o.form_key = ${opts.indicator.formKey}::text`);
  if (opts.formKey) c.push(sql`o.form_key = ${opts.formKey}::text`);
  if (opts.days) c.push(sql`o.observed_on = ANY(${dateArray(opts.days)})`);
  if (opts.range?.from) c.push(sql`o.observed_on >= ${opts.range.from}::date`);
  if (opts.range?.to) c.push(sql`o.observed_on <= ${opts.range.to}::date`);
  if (opts.fields) c.push(compileFilter(opts.fields, O));
  return c;
}

function and(conds: SQL[]): SQL {
  return conds.length ? sql.join(conds, sql` AND `) : sql`true`;
}

/**
 * Amount of a sum: the field, plus the further fields of `plus`. NULL when none of them holds a number (the record is
 * then left out, as for a single field); an empty field among filled ones adds nothing.
 */
function sumAmount(m: { field: string; plus?: string[] }): SQL {
  if (!m.plus?.length) return fieldNum(O, m.field);
  const parts = [m.field, ...m.plus].map((f) => fieldNum(O, f));
  return sql`(SELECT SUM(t.x) FROM unnest(ARRAY[${sql.join(parts, sql`, `)}]::numeric[]) AS t(x))`;
}

function measureParts(m: MeasureSpec): { cond: SQL; amount: SQL } {
  if (m.kind === "count") return { cond: m.filter ? compileFilter(m.filter, O) : sql`true`, amount: sql`1::numeric` };
  const num = sumAmount(m);
  const cond = m.filter ? compileFilter(m.filter, O) : sql`true`;
  return { cond: sql`(${cond} AND ${num} IS NOT NULL)`, amount: num };
}

const COLS = sql`o.state, o.region_id, o.district_id, o.commune_id, o.site_id`;

/** Per-record metrics: period_start, state, geography, category, v (addend) and d (denominator addend). */
function metricsSelect(opts: FactSelectOptions): SQL {
  const def = opts.indicator.definition;
  const obs = rel(opts.src.observations);
  const period = periodExpr(opts.grain);
  const base = baseConditions(opts);
  const top = def.filter ? [compileFilter(def.filter, O)] : [];

  switch (def.kind) {
    case "count":
      return sql`SELECT ${period} AS period_start, ${COLS}, ''::text AS category, 1::numeric AS v, NULL::numeric AS d
        FROM ${obs} o WHERE ${and([...base, ...top])}`;
    case "sum":
      return sql`SELECT ${period} AS period_start, ${COLS}, ''::text AS category, ${sumAmount(def)} AS v, NULL::numeric AS d
        FROM ${obs} o WHERE ${and([...base, ...top, sql`${sumAmount(def)} IS NOT NULL`])}`;
    case "ratio": {
      const n = measureParts(def.numerator);
      const d = measureParts(def.denominator);
      return sql`SELECT ${period} AS period_start, ${COLS}, ''::text AS category,
          CASE WHEN ${n.cond} THEN ${n.amount} ELSE 0::numeric END AS v,
          CASE WHEN ${d.cond} THEN ${d.amount} ELSE 0::numeric END AS d
        FROM ${obs} o WHERE ${and([...base, ...top, sql`(${n.cond} OR ${d.cond})`])}`;
    }
    case "breakdown": {
      const t = fieldText(O, def.field);
      const j = fieldJson(O, def.field);
      const cats = def.multiple
        ? sql`COALESCE(
            CASE WHEN COALESCE(${t}, '') = '' THEN NULL
                 WHEN jsonb_typeof(${j}) = 'array' THEN (SELECT array_agg(e.x) FROM jsonb_array_elements_text(${j}) e(x))
                 ELSE regexp_split_to_array(trim(${t}), '\\s+') END,
            ARRAY[${MISSING_CATEGORY}::text])`
        : sql`ARRAY[COALESCE(NULLIF(${t}, ''), ${MISSING_CATEGORY}::text)]`;
      // One per record, or the head count the record carries (`weight`): the categories then add up to people.
      // n_records still counts records, so the minimal cell size keeps protecting the records behind a figure.
      const amount = def.weight ? sql`COALESCE(${fieldNum(O, def.weight)}, 0::numeric)` : sql`1::numeric`;
      return sql`SELECT ${period} AS period_start, ${COLS}, c.category, ${amount} AS v, NULL::numeric AS d
          FROM ${obs} o CROSS JOIN LATERAL unnest(${cats}) AS c(category) WHERE ${and([...base, ...top])}
        UNION ALL
        SELECT ${period} AS period_start, ${COLS}, ${BASE_CATEGORY}::text AS category, ${amount} AS v, NULL::numeric AS d
          FROM ${obs} o WHERE ${and([...base, ...top, sql`COALESCE(${t}, '') <> ''`])}`;
    }
  }
}

/** Fact rows in the layout of indicator_aggregates, for every unit level plus the national total. */
export function buildFactSelect(opts: FactSelectOptions): SQL {
  return sql`SELECT ${opts.indicator.projectId}::uuid AS project_id, ${opts.indicator.id}::uuid AS indicator_id,
      ${opts.grain}::text AS grain, m.period_start, lv.unit_level, lv.unit_id, lv.site_id, m.state, m.category,
      SUM(m.v) AS value, SUM(m.d) AS denominator, COUNT(*)::int AS n_records
    FROM (${metricsSelect(opts)}) m
    CROSS JOIN LATERAL (VALUES
      ('country'::text, NULL::uuid, NULL::uuid),
      ('region', m.region_id, NULL::uuid),
      ('district', m.district_id, NULL::uuid),
      ('commune', m.commune_id, NULL::uuid),
      ('site', COALESCE(m.commune_id, m.district_id, m.region_id), m.site_id)
    ) AS lv(unit_level, unit_id, site_id)
    WHERE lv.unit_level = 'country'
       OR (lv.unit_level = 'site' AND lv.site_id IS NOT NULL)
       OR (lv.unit_level IN ('region', 'district', 'commune') AND lv.unit_id IS NOT NULL)
    GROUP BY m.period_start, lv.unit_level, lv.unit_id, lv.site_id, m.state, m.category`;
}

/** Final indicator value from stored additive components. */
export function finalValue(def: IndicatorDefinition, value: number, denominator: number | null): number | null {
  if (def.kind === "ratio") {
    if (denominator === null || denominator === 0) return null;
    return (value / denominator) * (def.scale ?? 1);
  }
  return value;
}

/** Conditions selecting the records behind an indicator value (drill-down, R-DB-5). */
export function recordConditions(def: IndicatorDefinition, category?: string | null): SQL[] {
  const top = def.filter ? [compileFilter(def.filter, O)] : [];
  switch (def.kind) {
    case "count":
      return top;
    case "sum":
      return [...top, sql`${sumAmount(def)} IS NOT NULL`];
    case "ratio": {
      const n = measureParts(def.numerator);
      const d = measureParts(def.denominator);
      return [...top, sql`(${n.cond} OR ${d.cond})`];
    }
    case "breakdown": {
      const t = fieldText(O, def.field);
      if (!category || category === BASE_CATEGORY) return [...top, sql`COALESCE(${t}, '') <> ''`];
      if (category === MISSING_CATEGORY) return [...top, sql`COALESCE(${t}, '') = ''`];
      return [...top, compileFilter(def.multiple ? { op: "contains", field: def.field, value: category } : { op: "eq", field: def.field, value: category }, O)];
    }
  }
}
