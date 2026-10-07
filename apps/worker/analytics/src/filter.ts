import { sql, type SQL } from "drizzle-orm";
import type { FilterNode, Scalar } from "@mdp/shared";
import { sqlList } from "./source";

/**
 * Compiles a field filter (JSON, validated by zod) to a parameterised SQL boolean over `<alias>.data`.
 * Field names are bound as parameters, never concatenated. A field is looked up as a flat key first
 * (KoBo keeps group paths such as "group/field" as keys), then as a nested path split on dots.
 */

export function fieldJson(alias: SQL, field: string): SQL {
  return sql`COALESCE(${alias}.data -> ${field}::text, ${alias}.data #> string_to_array(${field}::text, '.'))`;
}
export function fieldText(alias: SQL, field: string): SQL {
  return sql`COALESCE(${alias}.data ->> ${field}::text, ${alias}.data #>> string_to_array(${field}::text, '.'))`;
}
/** Numeric reading of a field, NULL when absent or not numeric. */
export function fieldNum(alias: SQL, field: string): SQL {
  return sql`analytics_num_text(${fieldText(alias, field)})`;
}

const SQL_OP = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
type CmpOp = keyof typeof SQL_OP;

function compare(alias: SQL, field: string, op: CmpOp, value: Scalar): SQL {
  const o = sql.raw(SQL_OP[op]);
  if (typeof value === "boolean") {
    const t = fieldText(alias, field);
    if (op !== "eq") return sql`false`;
    return value ? sql`COALESCE(${t} IN ('true', '1'), false)` : sql`COALESCE(${t} IN ('false', '0'), false)`;
  }
  if (typeof value === "number") return sql`COALESCE(${fieldNum(alias, field)} ${o} ${value}::numeric, false)`;
  return sql`COALESCE(${fieldText(alias, field)} ${o} ${value}::text, false)`;
}

export function compileFilter(node: FilterNode, alias: SQL = sql.raw("o")): SQL {
  switch (node.op) {
    case "eq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return compare(alias, node.field, node.op, node.value);
    case "neq":
      return sql`NOT ${compare(alias, node.field, "eq", node.value)}`;
    case "in":
    case "nin": {
      const allNum = node.values.every((v) => typeof v === "number");
      const arr = allNum
        ? sql`ARRAY[${sqlList(node.values.map((v) => sql`${v}::numeric`))}]::numeric[]`
        : sql`ARRAY[${sqlList(node.values.map((v) => sql`${String(v)}::text`))}]::text[]`;
      const subject = allNum ? fieldNum(alias, node.field) : fieldText(alias, node.field);
      const hit = sql`COALESCE(${subject} = ANY(${arr}), false)`;
      return node.op === "in" ? hit : sql`NOT ${hit}`;
    }
    case "contains": {
      const j = fieldJson(alias, node.field);
      const t = fieldText(alias, node.field);
      const v = String(node.value);
      return sql`COALESCE(CASE WHEN jsonb_typeof(${j}) = 'array'
        THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(${j}) e(x) WHERE e.x = ${v}::text)
        ELSE ${v}::text = ANY(string_to_array(${t}, ' ')) END, false)`;
    }
    case "exists":
      return sql`(COALESCE(${fieldText(alias, node.field)}, '') <> '')`;
    case "missing":
      return sql`(COALESCE(${fieldText(alias, node.field)}, '') = '')`;
    case "between": {
      if (typeof node.from === "number" && typeof node.to === "number") {
        return sql`COALESCE(${fieldNum(alias, node.field)} BETWEEN ${node.from}::numeric AND ${node.to}::numeric, false)`;
      }
      return sql`COALESCE(${fieldText(alias, node.field)} BETWEEN ${String(node.from)}::text AND ${String(node.to)}::text, false)`;
    }
    case "and":
      return sql`(${sql.join(node.conditions.map((c) => compileFilter(c, alias)), sql` AND `)})`;
    case "or":
      return sql`(${sql.join(node.conditions.map((c) => compileFilter(c, alias)), sql` OR `)})`;
    case "not":
      return sql`NOT ${compileFilter(node.condition, alias)}`;
  }
}
