import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { auditActor, isUniqueViolation, recordAudit, requireProject, ServiceError, type Db, type Executor, type RequestContext, type SessionUser } from "@mdp/db";
import {
  can,
  feFilterSetSchema,
  feWidgetSchema,
  type CreateDashboardInput,
  type DashboardConfigView,
  type DashboardDraftInput,
  type DashboardSummaryView,
  type FeFilterSet,
  type FeWidget,
  type FeWidgetType,
  type IndicatorView,
} from "@mdp/shared";
import { listIndicators } from "./indicators";
import { rows } from "./source";

/**
 * Dashboards and widgets: configuration saved per project, shareable (R-DB-1) and with a default dashboard (R-DB-7).
 * The wire format is the one of the dashboards front-end (widget types keyFigure/timeSeries/..., FilterSet); it is stored
 * as configuration in `dashboards` / `dashboard_widgets` and never interpreted by the server except for permissions.
 */

const TYPE_TO_DB: Record<FeWidgetType, string> = {
  keyFigure: "kpi",
  timeSeries: "timeseries",
  bar: "bar",
  stackedBar: "stacked_bar",
  donut: "donut",
  gauge: "gauge",
  table: "table",
  text: "text",
  map: "map",
};
const DB_TO_TYPE = Object.fromEntries(Object.entries(TYPE_TO_DB).map(([k, v]) => [v, k])) as Record<string, FeWidgetType>;

interface DashboardRecord {
  id: string;
  country_id: string;
  project_id: string;
  name: string;
  description: string | null;
  owner_id: string | null;
  owner_name: string | null;
  shared: boolean;
  is_default: boolean;
  global_filters: FeFilterSet;
  updated_at: Date;
}
interface WidgetRecord {
  id: string;
  type: string;
  title: string | null;
  indicator_id: string | null;
  config: { groupBy?: FeWidget["groupBy"]; groupField?: string; step?: FeWidget["step"]; layout?: FeWidget["layout"]; options?: FeWidget["options"] };
  filters: FeFilterSet;
}

const SELECT = sql`SELECT d.id, d.country_id, d.project_id, d.name, d.description, d.owner_id, u.name AS owner_name, d.shared, d.is_default, d.global_filters, d.updated_at
  FROM dashboards d LEFT JOIN users u ON u.id = d.owner_id`;

function summary(d: DashboardRecord): DashboardSummaryView {
  return {
    id: d.id,
    projectId: d.project_id,
    name: d.name,
    visibility: d.shared ? "project" : "private",
    isDefault: d.is_default,
    ownerId: d.owner_id,
    ...(d.owner_name ? { ownerName: d.owner_name } : {}),
    updatedAt: d.updated_at.toISOString(),
  };
}

async function widgetsOf(db: Executor, dashboardId: string): Promise<(FeWidget & { id: string })[]> {
  const list = await rows<WidgetRecord>(
    db,
    sql`SELECT id, type, title #>> '{}' AS title, indicator_id, config, filters FROM dashboard_widgets WHERE dashboard_id = ${dashboardId}::uuid ORDER BY sort_order, created_at`,
  );
  return list.map((w) => ({
    id: w.id,
    type: DB_TO_TYPE[w.type] as FeWidgetType,
    title: w.title ?? "",
    layout: w.config.layout ?? { w: 4, h: 2 },
    ...(w.indicator_id ? { indicatorId: w.indicator_id } : {}),
    ...(w.config.groupBy ? { groupBy: w.config.groupBy } : {}),
    ...(w.config.groupField ? { groupField: w.config.groupField } : {}),
    ...(w.config.step ? { step: w.config.step } : {}),
    filters: w.filters,
    options: w.config.options ?? {},
  }));
}

async function config(db: Executor, d: DashboardRecord): Promise<DashboardConfigView> {
  return { ...summary(d), ...(d.description ? { description: d.description } : {}), filters: d.global_filters, widgets: await widgetsOf(db, d.id) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Widgets may name their indicator by id or by code; both must belong to the project. */
async function resolveIndicatorIds(db: Executor, projectId: string, widgets: FeWidget[]): Promise<Map<string, string>> {
  const refs = [...new Set(widgets.map((w) => w.indicatorId).filter((x): x is string => Boolean(x)))];
  const out = new Map<string, string>();
  if (!refs.length) return out;
  const found = await rows<{ id: string; code: string }>(db, sql`SELECT id, code FROM indicators WHERE project_id = ${projectId}::uuid AND status = 'active'`);
  for (const ref of refs) {
    const hit = found.find((i) => i.id === ref || i.code === ref);
    if (!hit) throw new ServiceError("validation_failed", `Unknown indicator: ${ref}`);
    out.set(ref, hit.id);
  }
  return out;
}

async function insertWidgets(tx: Executor, dashboardId: string, projectId: string, widgets: FeWidget[]): Promise<void> {
  const ids = await resolveIndicatorIds(tx, projectId, widgets);
  let order = 0;
  for (const w of widgets) {
    if (w.type !== "text" && w.type !== "map" && !w.indicatorId) throw new ServiceError("validation_failed", "A data widget needs an indicator");
    const wanted = w.id && UUID.test(w.id) ? w.id : randomUUID();
    const clash = await rows<{ id: string }>(tx, sql`SELECT id FROM dashboard_widgets WHERE id = ${wanted}::uuid`);
    const id = clash.length ? randomUUID() : wanted;
    const cfg = { groupBy: w.groupBy, groupField: w.groupField, step: w.step, layout: w.layout, options: w.options };
    await tx.execute(sql`
      INSERT INTO dashboard_widgets (id, dashboard_id, type, title, indicator_id, config, filters, sort_order)
      VALUES (${id}::uuid, ${dashboardId}::uuid, ${TYPE_TO_DB[w.type]}, ${JSON.stringify(w.title)}::jsonb, ${w.indicatorId ? ids.get(w.indicatorId) : null}::uuid,
        ${JSON.stringify(cfg)}::jsonb, ${JSON.stringify(w.filters)}::jsonb, ${order++})`);
  }
}

/** Factory composition of a project dashboard, from the indicators flagged as key figures and map layers. */
export function defaultComposition(inds: IndicatorView[]): { filters: FeFilterSet; widgets: FeWidget[] } {
  const usable = inds.filter((i) => i.kind !== "breakdown");
  const kpis = usable.filter((i) => i.display.kpi).slice(0, 6);
  const headline = kpis[0] ?? usable[0];
  const widgets: FeWidget[] = kpis.map((i) => ({
    type: "keyFigure" as const,
    title: i.name.fr,
    layout: { w: 3 as const, h: 1 as const },
    indicatorId: i.id,
    groupBy: "none" as const,
    filters: {},
    options: i.display.direction === "higher_is_worse" ? { favourable: "down" as const } : i.display.direction === "higher_is_better" ? { favourable: "up" as const } : {},
  }));
  if (headline) {
    const layer = (headline.display.mapLayer ? headline : undefined) ?? usable.find((i) => i.display.mapLayer) ?? headline;
    widgets.push({ type: "map", title: layer.name.fr, layout: { w: 8, h: 3 }, indicatorId: layer.id, filters: {}, options: { mapLayer: layer.code } });
    widgets.push({ type: "timeSeries", title: headline.name.fr, layout: { w: 12, h: 2 }, indicatorId: headline.id, groupBy: "time", step: "day", filters: {}, options: {} });
  }
  return { filters: { period: { kind: "preset", preset: "last30" } }, widgets };
}

const factorySchema = z.object({ filters: feFilterSetSchema.default({}), widgets: z.array(feWidgetSchema).max(60) });

/**
 * Factory composition of a project: the one stored in `settings.analytics.defaultDashboard` when present and valid
 * (widgets name their indicators by code), otherwise the generic composition built from the indicator flags.
 */
export async function factoryComposition(db: Executor, projectId: string, inds: IndicatorView[]): Promise<{ filters: FeFilterSet; widgets: FeWidget[] }> {
  const [r] = await rows<{ cfg: unknown }>(db, sql`SELECT settings #> '{analytics,defaultDashboard}' AS cfg FROM projects WHERE id = ${projectId}::uuid`);
  if (r?.cfg) {
    const parsed = factorySchema.safeParse(r.cfg);
    if (parsed.success) return parsed.data;
  }
  return defaultComposition(inds);
}

/** Creates the default dashboard of a project when none exists and the project has indicators (R-DB-7). */
export async function ensureDefaultDashboard(db: Db, project: { id: string; countryId: string }, actor: SessionUser): Promise<void> {
  const [existing] = await rows<{ id: string }>(db, sql`SELECT id FROM dashboards WHERE project_id = ${project.id}::uuid AND is_default`);
  if (existing) return;
  const inds = await listIndicators(db, actor, project.id);
  if (inds.length === 0) return;
  const comp = await factoryComposition(db, project.id, inds);
  try {
    await db.transaction(async (tx) => {
      const [d] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO dashboards (country_id, project_id, name, shared, is_default, global_filters) VALUES (${project.countryId}::uuid, ${project.id}::uuid, 'Default', true, true, ${JSON.stringify(comp.filters)}::jsonb) RETURNING id`,
      );
      await insertWidgets(tx, d!.id, project.id, comp.widgets);
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err; // created concurrently
  }
}

function visible(user: SessionUser, d: DashboardRecord, project: { id: string; countryId: string }): boolean {
  return d.is_default || d.shared || d.owner_id === user.id || can(user, "project:update", project);
}

export async function listDashboards(db: Db, user: SessionUser, projectId: string): Promise<DashboardSummaryView[]> {
  const project = await requireProject(db, user, projectId, "data:read");
  await ensureDefaultDashboard(db, project, user);
  const list = await rows<DashboardRecord>(db, sql`${SELECT} WHERE d.project_id = ${projectId}::uuid ORDER BY d.is_default DESC, d.name`);
  return list.filter((d) => visible(user, d, project)).map(summary);
}

async function load(db: Executor, user: SessionUser, id: string, action: "data:read" | "dashboard:build" = "data:read") {
  if (!UUID.test(id)) throw new ServiceError("not_found", "Dashboard not found");
  const [d] = await rows<DashboardRecord>(db, sql`${SELECT} WHERE d.id = ${id}::uuid`);
  if (!d) throw new ServiceError("not_found", "Dashboard not found");
  const project = await requireProject(db, user, d.project_id, action);
  if (!visible(user, d, project)) throw new ServiceError("not_found", "Dashboard not found");
  return { d, project };
}

export async function getDashboard(db: Executor, user: SessionUser, id: string): Promise<DashboardConfigView> {
  const { d } = await load(db, user, id);
  return config(db, d);
}

export async function createDashboard(db: Db, ctx: RequestContext, input: CreateDashboardInput): Promise<DashboardConfigView> {
  const project = await requireProject(db, ctx.actor, input.projectId, "dashboard:build");
  return db.transaction(async (tx) => {
    const [d] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO dashboards (country_id, project_id, name, description, owner_id, shared, global_filters)
          VALUES (${project.countryId}::uuid, ${project.id}::uuid, ${input.name}, ${input.description ?? null}, ${ctx.actor.id}::uuid, ${input.visibility === "project"}, ${JSON.stringify(input.filters)}::jsonb)
          RETURNING id`,
    );
    await insertWidgets(tx, d!.id, project.id, input.widgets);
    const [rec] = await rows<DashboardRecord>(tx, sql`${SELECT} WHERE d.id = ${d!.id}::uuid`);
    const out = await config(tx, rec!);
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: project.countryId, projectId: project.id, action: "dashboard.create", entityType: "dashboard", entityId: out.id, next: out, ip: ctx.ip, requestId: ctx.requestId });
    return out;
  });
}

function assertEditable(user: SessionUser, d: DashboardRecord, project: { id: string; countryId: string }): void {
  // The owner edits their dashboards; managers and administrators edit any; the default dashboard is edited by anyone who builds dashboards.
  if (d.owner_id === user.id || can(user, "project:update", project) || (d.is_default && can(user, "dashboard:build", project))) return;
  throw new ServiceError("forbidden", "Not allowed to edit this dashboard");
}

/** Replaces the whole composition (PUT). */
export async function replaceDashboard(db: Db, ctx: RequestContext, id: string, draft: DashboardDraftInput): Promise<DashboardConfigView> {
  const { d, project } = await load(db, ctx.actor, id, "dashboard:build");
  assertEditable(ctx.actor, d, project);
  const before = await config(db, d);
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE dashboards SET name = ${draft.name}, description = ${draft.description ?? null}, shared = ${d.is_default ? true : draft.visibility === "project"},
        global_filters = ${JSON.stringify(draft.filters)}::jsonb, updated_at = now() WHERE id = ${id}::uuid`);
    await tx.execute(sql`DELETE FROM dashboard_widgets WHERE dashboard_id = ${id}::uuid`);
    await insertWidgets(tx, id, project.id, draft.widgets);
    const [rec] = await rows<DashboardRecord>(tx, sql`${SELECT} WHERE d.id = ${id}::uuid`);
    const out = await config(tx, rec!);
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: project.countryId, projectId: project.id, action: "dashboard.update", entityType: "dashboard", entityId: id, previous: before, next: out, ip: ctx.ip, requestId: ctx.requestId });
    return out;
  });
}

/** Restores the factory composition of the default dashboard (R-DB-7). */
export async function resetDashboard(db: Db, ctx: RequestContext, id: string): Promise<DashboardConfigView> {
  const { d, project } = await load(db, ctx.actor, id, "dashboard:build");
  if (!d.is_default) throw new ServiceError("conflict", "Only the default dashboard can be reset");
  assertEditable(ctx.actor, d, project);
  const inds = await listIndicators(db, ctx.actor, project.id);
  const comp = await factoryComposition(db, project.id, inds);
  const before = await config(db, d);
  return db.transaction(async (tx) => {
    await tx.execute(sql`UPDATE dashboards SET global_filters = ${JSON.stringify(comp.filters)}::jsonb, updated_at = now() WHERE id = ${id}::uuid`);
    await tx.execute(sql`DELETE FROM dashboard_widgets WHERE dashboard_id = ${id}::uuid`);
    await insertWidgets(tx, id, project.id, comp.widgets);
    const [rec] = await rows<DashboardRecord>(tx, sql`${SELECT} WHERE d.id = ${id}::uuid`);
    const out = await config(tx, rec!);
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: project.countryId, projectId: project.id, action: "dashboard.update", entityType: "dashboard", entityId: id, previous: before, next: { ...out, reset: true }, ip: ctx.ip, requestId: ctx.requestId });
    return out;
  });
}

export async function deleteDashboard(db: Db, ctx: RequestContext, id: string): Promise<void> {
  const { d, project } = await load(db, ctx.actor, id, "dashboard:build");
  assertEditable(ctx.actor, d, project);
  if (d.is_default) throw new ServiceError("conflict", "The default dashboard cannot be deleted; edit or reset it instead");
  const before = await config(db, d);
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM dashboards WHERE id = ${id}::uuid`);
    await recordAudit(tx, { actor: auditActor(ctx.actor), countryId: project.countryId, projectId: project.id, action: "dashboard.delete", entityType: "dashboard", entityId: id, previous: before, ip: ctx.ip, requestId: ctx.requestId });
  });
}
