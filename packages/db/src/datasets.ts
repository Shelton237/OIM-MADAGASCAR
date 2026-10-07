import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  accessibleProjectIds,
  allowedTransitions,
  can,
  isExportableState,
  isProvisionalState,
  rolesOnProject,
  visibleStates,
  type Action,
  type CreateDatasetInput,
  type DatasetState,
  type Role,
  type WorkflowConfig,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext, type SessionUser } from "./context";
import { isUniqueViolation, ServiceError } from "./errors";
import { auditEvents, projects, users, type ProjectRow } from "./schema";
import { comments, datasets, datasetSubmissions, type DatasetRow } from "./schema-core";
import { loadWorkflowConfig } from "./workflow-config";

/**
 * Datasets (lots): creation, listing, summary and access control. State changes live in ./workflow.ts.
 * Visibility of a dataset depends on its state and the caller's roles on the project (SRS 6.2).
 */

export interface DatasetView {
  id: string;
  countryId: string;
  projectId: string;
  projectName: string;
  code: string;
  name: string;
  periodLabel: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  state: DatasetState;
  /** True while the data is not validated: screens must show the provisional disclaimer (R-VW-1). */
  provisional: boolean;
  version: number;
  note: string | null;
  submissionCount: number;
  lastAction: { label: string; at: Date; actor: string | null } | null;
  stateChangedAt: Date;
  createdAt: Date;
}

export interface DatasetDetail extends DatasetView {
  /** Only what the server lets this caller do (R-NF-11). */
  allowedTransitions: { to: DatasetState; requireReason: boolean }[];
  blockers: { code: "unresolved_threads"; count: number }[];
  exportable: boolean;
}

export interface DatasetAccess {
  dataset: DatasetRow;
  project: ProjectRow;
  roles: Role[];
}

/**
 * Loads a dataset the caller may see. Unknown, unreadable and invisible-state datasets all answer not_found
 * so ids cannot be probed. `action` (optional) adds a project permission check (forbidden).
 */
export async function loadDatasetAccess(
  db: Executor,
  user: SessionUser,
  datasetId: string,
  opts: { action?: Action; lock?: boolean } = {},
): Promise<DatasetAccess> {
  const q = db.select().from(datasets).where(eq(datasets.id, datasetId));
  const [dataset] = opts.lock ? await q.for("update") : await q;
  if (!dataset) throw new ServiceError("not_found", "Dataset not found");
  const [project] = await db.select().from(projects).where(eq(projects.id, dataset.projectId));
  if (!project || !can(user, "data:read", project)) throw new ServiceError("not_found", "Dataset not found");
  const roles = rolesOnProject(user, project);
  if (!visibleStates(roles).includes(dataset.state)) throw new ServiceError("not_found", "Dataset not found");
  if (opts.action && !can(user, opts.action, project)) throw new ServiceError("forbidden", "Not allowed");
  return { dataset, project, roles };
}

async function userNames(db: Executor, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function submissionCounts(db: Executor, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ datasetId: datasetSubmissions.datasetId, n: count() })
    .from(datasetSubmissions)
    .where(inArray(datasetSubmissions.datasetId, ids))
    .groupBy(datasetSubmissions.datasetId);
  return new Map(rows.map((r) => [r.datasetId, Number(r.n)]));
}

export async function toDatasetViews(db: Executor, rows: DatasetRow[], projectNames: Map<string, string>): Promise<DatasetView[]> {
  const [names, counts] = await Promise.all([
    userNames(db, rows.map((r) => r.lastActionBy)),
    submissionCounts(db, rows.map((r) => r.id)),
  ]);
  return rows.map((d) => ({
    id: d.id,
    countryId: d.countryId,
    projectId: d.projectId,
    projectName: projectNames.get(d.projectId) ?? "",
    code: d.code,
    name: d.name,
    periodLabel: d.periodLabel,
    periodStart: d.periodStart,
    periodEnd: d.periodEnd,
    state: d.state,
    provisional: isProvisionalState(d.state),
    version: d.version,
    note: d.note,
    submissionCount: counts.get(d.id) ?? 0,
    lastAction:
      d.lastAction && d.lastActionAt
        ? { label: d.lastAction, at: d.lastActionAt, actor: d.lastActionBy ? (names.get(d.lastActionBy) ?? null) : null }
        : null,
    stateChangedAt: d.stateChangedAt,
    createdAt: d.createdAt,
  }));
}

export async function openThreadCount(db: Executor, datasetId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(comments)
    .where(and(eq(comments.datasetId, datasetId), isNull(comments.parentId), isNull(comments.resolvedAt)));
  return Number(row?.n ?? 0);
}

/** Dataset detail with the transitions this caller may perform and what currently blocks validation. */
export function buildDetail(view: DatasetView, access: DatasetAccess, config: WorkflowConfig, openThreads: number): DatasetDetail {
  const allowed = allowedTransitions(config, access.dataset.state, access.roles).map((t) => ({ to: t.to, requireReason: t.requireReason }));
  const blockers: DatasetDetail["blockers"] = [];
  if (config.blockOnOpenThreads && openThreads > 0) blockers.push({ code: "unresolved_threads", count: openThreads });
  return {
    ...view,
    allowedTransitions: allowed.filter((t) => !(t.to === "validated" && blockers.length)),
    blockers,
    exportable: isExportableState(view.state, config),
  };
}

export async function getDataset(db: Executor, ctx: RequestContext, datasetId: string): Promise<DatasetDetail> {
  const access = await loadDatasetAccess(db, ctx.actor, datasetId);
  const [config, open, [view]] = await Promise.all([
    loadWorkflowConfig(db, access.project.id),
    openThreadCount(db, datasetId),
    toDatasetViews(db, [access.dataset], new Map([[access.project.id, access.project.name]])),
  ]);
  return buildDetail(view as DatasetView, access, config, open);
}

/** Row-level filter: for each readable project, only the states its roles may see. */
async function visibilityFilter(
  db: Executor,
  user: SessionUser,
  projectId?: string,
): Promise<{ cond: SQL | undefined; names: Map<string, string>; none: boolean }> {
  const ids = accessibleProjectIds(user, "data:read");
  let rows = await db.select().from(projects).where(projectId ? eq(projects.id, projectId) : undefined);
  if (ids !== "all") rows = rows.filter((p) => ids.includes(p.id));
  rows = rows.filter((p) => can(user, "data:read", p));
  const names = new Map(rows.map((p) => [p.id, p.name]));
  const parts: SQL[] = [];
  for (const p of rows) {
    const states = visibleStates(rolesOnProject(user, p));
    if (states.length) parts.push(and(eq(datasets.projectId, p.id), inArray(datasets.state, states)) as SQL);
  }
  if (!parts.length) return { cond: undefined, names, none: true };
  return { cond: or(...parts), names, none: false };
}

export async function listDatasets(
  db: Executor,
  user: SessionUser,
  q: { projectId?: string; state?: DatasetState; q?: string; limit: number; offset: number },
): Promise<{ items: DatasetView[]; total: number }> {
  const vis = await visibilityFilter(db, user, q.projectId);
  if (vis.none) return { items: [], total: 0 };
  const conds: SQL[] = [vis.cond as SQL];
  if (q.state) conds.push(eq(datasets.state, q.state));
  if (q.q) conds.push(or(ilike(datasets.code, `%${q.q.replace(/[%_\\]/g, "\\$&")}%`), ilike(datasets.name, `%${q.q.replace(/[%_\\]/g, "\\$&")}%`)) as SQL);
  const where = and(...conds);
  const [rows, [total]] = await Promise.all([
    db.select().from(datasets).where(where).orderBy(desc(datasets.updatedAt), asc(datasets.code)).limit(q.limit).offset(q.offset),
    db.select({ n: count() }).from(datasets).where(where),
  ]);
  return { items: await toDatasetViews(db, rows, vis.names), total: Number(total?.n ?? 0) };
}

export interface DatasetSummary {
  states: { state: DatasetState; datasets: number; submissions: number }[];
  /** Mean days between dataset creation and publication, from audit events; null when nothing was published. */
  avgDaysIngestToPublish: number | null;
}

/** Counters per state for the pipeline header (only states the caller may see). */
export async function datasetSummary(db: Executor, user: SessionUser, projectId?: string): Promise<DatasetSummary> {
  const vis = await visibilityFilter(db, user, projectId);
  if (vis.none) return { states: [], avgDaysIngestToPublish: null };
  const grouped = await db
    .select({ state: datasets.state, datasets: sql<number>`count(distinct ${datasets.id})::int`, submissions: sql<number>`count(${datasetSubmissions.submissionId})::int` })
    .from(datasets)
    .leftJoin(datasetSubmissions, eq(datasetSubmissions.datasetId, datasets.id))
    .where(vis.cond)
    .groupBy(datasets.state);
  const byState = new Map(grouped.map((g) => [g.state, g]));
  const visible = new Set<DatasetState>();
  for (const part of grouped) visible.add(part.state);
  const [avg] = await db
    .select({ days: sql<number | null>`avg(extract(epoch from (${auditEvents.occurredAt} - ${datasets.createdAt})) / 86400.0)::float8` })
    .from(auditEvents)
    .innerJoin(datasets, sql`${datasets.id}::text = ${auditEvents.entityId}`)
    .where(and(eq(auditEvents.entityType, "dataset"), eq(auditEvents.action, "dataset.transition"), sql`${auditEvents.newValue}->>'state' = 'published'`, vis.cond));
  const states = (["ingested", "provisional", "under_review", "validated", "published", "rejected"] as DatasetState[])
    .filter((s) => visible.has(s))
    .map((s) => ({ state: s, datasets: byState.get(s)?.datasets ?? 0, submissions: byState.get(s)?.submissions ?? 0 }));
  return { states, avgDaysIngestToPublish: avg?.days ?? null };
}

export async function createDataset(db: Db, ctx: RequestContext, input: CreateDatasetInput): Promise<DatasetView> {
  const [project] = await db.select().from(projects).where(eq(projects.id, input.projectId));
  if (!project || !can(ctx.actor, "project:read", project)) throw new ServiceError("not_found", "Project not found");
  if (!can(ctx.actor, "dataset:manage", project)) throw new ServiceError("forbidden", "Not allowed");
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(datasets)
        .values({
          countryId: project.countryId,
          projectId: project.id,
          code: input.code,
          name: input.name ?? input.code,
          periodLabel: input.periodLabel ?? null,
          periodStart: input.periodStart ?? null,
          periodEnd: input.periodEnd ?? null,
          note: input.note ?? null,
          createdBy: ctx.actor.id,
          lastAction: "created",
          lastActionAt: new Date(),
          lastActionBy: ctx.actor.id,
        })
        .returning();
      const [view] = await toDatasetViews(tx, [row as DatasetRow], new Map([[project.id, project.name]]));
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId: project.countryId,
        projectId: project.id,
        action: "dataset.create",
        entityType: "dataset",
        entityId: (row as DatasetRow).id,
        next: { code: input.code, state: "ingested", periodLabel: input.periodLabel ?? null },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return view as DatasetView;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "A dataset with this code already exists in the project");
    throw err;
  }
}

/**
 * Links submissions to a dataset. `ctx` is null for system callers (ingestion worker); user callers need
 * `dataset:manage`. A submission belongs to one dataset only: already-linked ids are reported, not moved.
 * Linking into a validated or published dataset is refused (it would change validated content silently, R-VW-5).
 */
export async function attachSubmissions(
  db: Db,
  ctx: RequestContext | null,
  datasetId: string,
  submissionIds: string[],
): Promise<{ attached: number; alreadyLinked: string[] }> {
  return db.transaction(async (tx) => {
    let dataset: DatasetRow;
    let project: ProjectRow;
    if (ctx) {
      const access = await loadDatasetAccess(tx, ctx.actor, datasetId, { action: "dataset:manage", lock: true });
      dataset = access.dataset;
      project = access.project;
    } else {
      const [d] = await tx.select().from(datasets).where(eq(datasets.id, datasetId)).for("update");
      if (!d) throw new ServiceError("not_found", "Dataset not found");
      const [p] = await tx.select().from(projects).where(eq(projects.id, d.projectId));
      dataset = d;
      project = p as ProjectRow;
    }
    if (dataset.state === "validated" || dataset.state === "published") {
      throw new ServiceError("invalid_transition", "Records cannot be added to a validated or published dataset; reopen it first");
    }
    const unique = [...new Set(submissionIds)];
    const inserted = await tx
      .insert(datasetSubmissions)
      .values(unique.map((submissionId) => ({ datasetId, submissionId, addedBy: ctx?.actor.id ?? null })))
      .onConflictDoNothing()
      .returning({ submissionId: datasetSubmissions.submissionId });
    const done = new Set(inserted.map((r) => r.submissionId));
    const alreadyLinked = unique.filter((id) => !done.has(id));
    if (inserted.length) {
      await recordAudit(tx, {
        actor: ctx ? auditActor(ctx.actor) : null,
        countryId: project.countryId,
        projectId: project.id,
        action: "dataset.submissions_attach",
        entityType: "dataset",
        entityId: datasetId,
        next: { attached: inserted.length, alreadyLinked: alreadyLinked.length },
        ip: ctx?.ip,
        requestId: ctx?.requestId,
      });
    }
    return { attached: inserted.length, alreadyLinked };
  });
}

/** Record-level overview of a dataset (ids only, no respondent identity: R-NF-13) with comment counters. */
export async function listDatasetRecords(
  db: Executor,
  user: SessionUser,
  datasetId: string,
  page: { limit: number; offset: number },
): Promise<{ items: { submissionId: string; commentCount: number; openThreads: number }[]; total: number }> {
  await loadDatasetAccess(db, user, datasetId);
  const [rows, [total]] = await Promise.all([
    db
      .select({
        submissionId: datasetSubmissions.submissionId,
        commentCount: sql<number>`count(${comments.id})::int`,
        openThreads: sql<number>`count(${comments.id}) filter (where ${comments.parentId} is null and ${comments.resolvedAt} is null)::int`,
      })
      .from(datasetSubmissions)
      .leftJoin(comments, and(eq(comments.datasetId, datasetSubmissions.datasetId), eq(comments.submissionId, datasetSubmissions.submissionId)))
      .where(eq(datasetSubmissions.datasetId, datasetId))
      .groupBy(datasetSubmissions.submissionId)
      .orderBy(asc(datasetSubmissions.submissionId))
      .limit(page.limit)
      .offset(page.offset),
    db.select({ n: count() }).from(datasetSubmissions).where(eq(datasetSubmissions.datasetId, datasetId)),
  ]);
  return { items: rows, total: Number(total?.n ?? 0) };
}

/** Dataset history (R-AC-3): who moved it where, when and why, read from the append-only audit log. */
export async function datasetHistory(db: Executor, user: SessionUser, datasetId: string) {
  await loadDatasetAccess(db, user, datasetId);
  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "dataset"), eq(auditEvents.entityId, datasetId)))
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id));
  return rows.map((r) => {
    const prev = (r.previousValue ?? {}) as { state?: string };
    const next = (r.newValue ?? {}) as { state?: string; reason?: string | null };
    return { at: r.occurredAt, actor: r.actorEmail, action: r.action, from: prev.state ?? null, to: next.state ?? null, reason: next.reason ?? null, details: r.newValue };
  });
}
