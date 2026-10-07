import { sql } from "drizzle-orm";
import { auditActor, recordAudit, requireProject, ServiceError, type Db, type Executor, type RequestContext, type SessionUser } from "@mdp/db";
import { can } from "@mdp/shared";
import { contractQuerySchema, filtersOf, kindOf, pick, runQuery, type ContractContext, type ContractQuery, type Locale, type QueryResult } from "./contract";
import { drillAggregate, drillRecords, type DrillResult } from "./drilldown";
import { toCsv, toXlsx, type ExportTable } from "./export";
import { findIndicator, type IndicatorRecord } from "./indicators";
import { unitsById } from "./geo";
import { PRODUCTION_SOURCE, rows, type SourceRelations } from "./source";
import { minCellSize, type ResolvedFilters } from "./read";
import type { UnitLevel } from "@mdp/shared";

/** Glue between the route handlers and the services: authorisation of an indicator reference, drill-down and export flows. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { contractQuerySchema };

/** Resolves an indicator by id or by code inside a project the user may read; 404 otherwise. */
export async function indicatorFor(db: Executor, user: SessionUser, projectId: string, ref: string): Promise<{ ind: IndicatorRecord; countryId: string }> {
  const project = await requireProject(db, user, projectId, "data:read");
  let ind: IndicatorRecord | null = null;
  if (UUID.test(ref)) {
    ind = await findIndicator(db, ref);
  } else {
    const [r] = await rows<{ id: string }>(db, sql`SELECT id FROM indicators WHERE project_id = ${projectId}::uuid AND code = ${ref}`);
    ind = r ? await findIndicator(db, r.id) : null;
  }
  if (!ind || ind.project_id !== projectId || ind.status !== "active") throw new ServiceError("not_found", "Indicator not found");
  return { ind, countryId: project.countryId };
}

export function localeOf(q: { locale?: Locale }, user: SessionUser): Locale {
  return q.locale ?? (user.locale === "en" ? "en" : "fr");
}

export async function contractContext(db: Executor, user: SessionUser, projectId: string, q: { locale?: Locale }, src?: SourceRelations): Promise<ContractContext> {
  const project = await requireProject(db, user, projectId, "data:read");
  return { db, user, countryId: project.countryId, locale: localeOf(q, user), ...(src ? { src } : {}) };
}

/** Record-level access is limited to roles that handle records (analysts, reviewers, administrators). */
export const canSeeRecords = (user: SessionUser, project: { id: string; countryId: string }) => can(user, "data:edit", project) || can(user, "data:validate", project);

async function drillLevel(c: ContractContext, f: ResolvedFilters): Promise<UnitLevel> {
  if (f.siteIds.length) return "site";
  if (f.unitIds.length) return (await unitsById(c.db, c.src ?? PRODUCTION_SOURCE, [f.unitIds[0] as string])).get(f.unitIds[0] as string)?.level ?? "district";
  return "country";
}

export interface RecordsResult extends DrillResult {
  asOf: string | null;
  individualLevel: boolean;
  minCount: number;
}

/** GET /records: aggregate rows by default, observations (restricted fields, audited) on request. */
export async function runRecords(db: Db, ctx: RequestContext, q: ContractQuery, src?: SourceRelations): Promise<RecordsResult> {
  if (!q.projectId || !q.indicatorId) throw new ServiceError("validation_failed", "projectId and indicatorId are required");
  const project = await requireProject(db, ctx.actor, q.projectId, "data:read");
  const { ind } = await indicatorFor(db, ctx.actor, q.projectId, q.indicatorId);
  const c = await contractContext(db, ctx.actor, q.projectId, q, src);
  const f = filtersOf(q);
  const level = await drillLevel(c, f);
  const opts = { src, level, unitIds: f.unitIds, siteIds: f.siteIds, category: null, limit: q.limit, offset: q.offset };
  const minCount = await minCellSize(db, project.id);
  const asOf = ind.computed_at ? ind.computed_at.toISOString() : null;
  if (q.individual) {
    if (!canSeeRecords(ctx.actor, project)) throw new ServiceError("forbidden", "Record-level access requires an analyst, reviewer or administrator role");
    const result = await drillRecords(db, ind, f, opts);
    await recordAudit(db, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: "analytics.drilldown_records",
      entityType: "indicator",
      entityId: ind.id,
      next: { indicator: ind.code, rows: result.rows.length, total: result.total, filters: { from: f.from, to: f.to, unitIds: f.unitIds, siteIds: f.siteIds, states: f.states } },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { ...result, asOf, individualLevel: true, minCount };
  }
  return { ...(await drillAggregate(db, ind, f, opts)), asOf, individualLevel: false, minCount };
}

export interface ExportFile {
  body: string | Buffer;
  contentType: string;
  filename: string;
}

function tableOfQuery(title: string, r: QueryResult): ExportTable {
  const columns = r.columns ?? [{ key: "label", label: "label" }, { key: "value", label: "value" }];
  const data = r.rows ?? [];
  return {
    title,
    columns: columns.map((c) => ({ key: c.key, label: c.label })),
    rows: data,
    info: [
      ["Data as of", r.asOf ?? "n/a"],
      ["Provisional records (%)", String(Math.round(r.provisionalShare * 1000) / 10)],
      ["Records", String(r.recordCount)],
    ],
  };
}

/** GET /export: what a widget shows (`widget`), its daily aggregate rows or its records. CSV or XLSX; audited. */
export async function runExport(db: Db, ctx: RequestContext, q: ContractQuery, src?: SourceRelations): Promise<ExportFile> {
  if (!q.projectId || !q.indicatorId) throw new ServiceError("validation_failed", "projectId and indicatorId are required");
  const project = await requireProject(db, ctx.actor, q.projectId, "export:run");
  const { ind } = await indicatorFor(db, ctx.actor, q.projectId, q.indicatorId);
  const c = await contractContext(db, ctx.actor, q.projectId, q, src);
  const f = filtersOf(q);
  const content = q.content ?? "widget";
  const title = pick(ind.name, c.locale) ?? ind.code;
  let table: ExportTable;
  if (content === "widget") {
    table = tableOfQuery(title, await runQuery(c, ind, f, q.groupBy, q.level));
  } else {
    const level = await drillLevel(c, f);
    const opts = { src, level, unitIds: f.unitIds, siteIds: f.siteIds, category: null, limit: 10_000, offset: 0 };
    let d: DrillResult;
    if (content === "records") {
      if (!canSeeRecords(ctx.actor, project)) throw new ServiceError("forbidden", "Record-level export requires an analyst, reviewer or administrator role");
      d = await drillRecords(db, ind, f, opts);
    } else {
      d = await drillAggregate(db, ind, f, opts);
    }
    table = { title, columns: d.columns, rows: d.rows, info: [["Data as of", ind.computed_at?.toISOString() ?? "n/a"], ["Content", d.mode], ["Rows", String(d.rows.length)]] };
  }
  await recordAudit(db, {
    actor: auditActor(ctx.actor),
    countryId: project.countryId,
    projectId: project.id,
    action: "analytics.export",
    entityType: "indicator",
    entityId: ind.id,
    next: { format: q.format ?? "csv", content, indicator: ind.code, groupBy: q.groupBy ?? null, rows: table.rows.length, kind: kindOf(ind) },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  const safe = title.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60) || "export";
  if (q.format === "xlsx") {
    return { body: await toXlsx(table), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: `${safe}.xlsx` };
  }
  return { body: toCsv(table), contentType: "text/csv; charset=utf-8", filename: `${safe}.csv` };
}
