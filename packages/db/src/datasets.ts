import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  accessibleProjectIds,
  allowedTransitions,
  can,
  DATASET_STATES,
  fieldPathSchema,
  INFORMATIONAL_QUALITY_FLAGS,
  isExportableState,
  isProvisionalState,
  REGIONAL_DECISION_ROLES,
  rolesOnProject,
  visibleStates,
  type Action,
  type CreateDatasetInput,
  type DatasetState,
  type FourEyesContext,
  type RegionalMode,
  type Role,
  type WorkflowConfig,
  type WorkflowLevels,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext, type SessionUser } from "./context";
import { isUniqueViolation, ServiceError } from "./errors";
import { auditEvents, formChoices, formFields, forms, indicators, projects, sites, submissionKeys, submissions, users, type ProjectRow } from "./schema";
import { comments, datasets, datasetSnapshots, datasetSubmissions, type DatasetRow } from "./schema-core";
import { datasetComposition } from "./snapshots";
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
  /** Set while validated / published: when the composition was frozen (ADR-0019). */
  frozenAt: Date | null;
  /** sha256 of the last snapshot of the composition, null when never frozen. */
  compositionSha256: string | null;
  /** A change of its records reopened the batch after validation; null once validated again. */
  changedAfterValidationAt: Date | null;
}

/** Quality flags of the usable records of a batch (ADR-0019). */
export interface DatasetAnomalies {
  /** Records with at least one anomaly flag (informational flags such as location_from_point do not count). */
  records: number;
  /** Records per flag, most frequent first. */
  byFlag: { flag: string; count: number }[];
}

export interface DatasetDetail extends DatasetView {
  /** Only what the server lets this caller do (R-NF-11). */
  allowedTransitions: { to: DatasetState; requireReason: boolean }[];
  blockers: { code: "unresolved_threads" | "four_eyes"; count: number }[];
  exportable: boolean;
  /** Circuit of the project (ADR-0025): number of levels and how the regional level is performed. */
  workflow: { levels: WorkflowLevels; fourEyes: boolean; regionalMode: RegionalMode };
  /** The caller may record an external regional decision on this batch (`regional.mode = "external"`, state `regional_review`). */
  regionalDecisionAllowed: boolean;
  anomalies: DatasetAnomalies;
  /** Usable records (ADR-0010) and the sha256 of that composition now; `matchesSnapshot` is null when never frozen. */
  composition: { count: number; sha256: string; matchesSnapshot: boolean | null };
  /** Names of the forms the usable records of the batch come from, in alphabetical order (empty for an empty batch). */
  sources: string[];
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
    frozenAt: d.frozenAt ?? null,
    compositionSha256: d.compositionSha256 ?? null,
    changedAfterValidationAt: d.changedAfterValidationAt ?? null,
  }));
}

/**
 * Usable records of a batch joined to their submission row through submission_keys, so that each probe of the
 * partitioned table carries submitted_at. Usable: ADR-0010 (superseded_by IS NULL AND kobo_deleted_at IS NULL).
 */
const USABLE_FROM = sql`dataset_submissions ds
  JOIN submission_keys k ON k.id = ds.submission_id
  JOIN submissions s ON s.id = k.id AND s.submitted_at = k.submitted_at`;
const usableWhere = (datasetId: string) => sql`ds.dataset_id = ${datasetId}::uuid AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL`;
/** Literal of the informational flags, bound as one parameter. */
const INFO_FLAGS = `{${INFORMATIONAL_QUALITY_FLAGS.join(",")}}`;
/** The record carries at least one flag that is not informational (an anomaly). */
const hasAnomaly = (flags: SQL | string) => sql`NOT (${typeof flags === "string" ? sql.raw(flags) : flags} <@ ${INFO_FLAGS}::text[])`;

/** Anomaly counters of a batch for the Validation screen header. */
export async function datasetAnomalies(db: Executor, datasetId: string): Promise<DatasetAnomalies> {
  const [records, flags] = await Promise.all([
    db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${USABLE_FROM} WHERE ${usableWhere(datasetId)} AND ${hasAnomaly("s.quality_flags")}`),
    db.execute<{ flag: string; n: number }>(sql`SELECT f.flag, count(*)::int AS n
      FROM ${USABLE_FROM} CROSS JOIN LATERAL unnest(s.quality_flags) AS f(flag)
      WHERE ${usableWhere(datasetId)}
      GROUP BY f.flag ORDER BY n DESC, f.flag LIMIT 50`),
  ]);
  return { records: Number(records.rows[0]?.n ?? 0), byFlag: flags.rows.map((r) => ({ flag: r.flag, count: Number(r.n) })) };
}

export async function openThreadCount(db: Executor, datasetId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(comments)
    .where(and(eq(comments.datasetId, datasetId), isNull(comments.parentId), isNull(comments.resolvedAt)));
  return Number(row?.n ?? 0);
}

export interface DatasetTrust {
  anomalies: DatasetAnomalies;
  composition: DatasetDetail["composition"];
  sources: string[];
}

/** Anomaly counters and current composition of a batch (ADR-0019). */
export async function datasetTrust(db: Executor, dataset: Pick<DatasetRow, "id" | "compositionSha256">): Promise<DatasetTrust> {
  const [anomalies, c, from] = await Promise.all([
    datasetAnomalies(db, dataset.id),
    datasetComposition(db, dataset.id),
    // Usable rows only (ADR-0010): a superseded or deleted record no longer counts as a source of the batch.
    db.execute<{ name: string }>(sql`
      SELECT DISTINCT f.name FROM dataset_submissions ds
        JOIN submissions s ON s.id = ds.submission_id AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL
        JOIN forms f ON f.id = s.form_id
       WHERE ds.dataset_id = ${dataset.id}::uuid ORDER BY f.name`),
  ]);
  return {
    sources: from.rows.map((r) => r.name),
    anomalies,
    composition: { count: c.count, sha256: c.sha256, matchesSnapshot: dataset.compositionSha256 ? c.sha256 === dataset.compositionSha256 : null },
  };
}

/**
 * Four-eyes rule (ADR-0025): who submitted the batch to review, from the audit log (the last `provisional -> under_review`
 * transition). Null when the batch never went through that transition or when the system did it.
 */
export async function datasetSubmitter(db: Executor, datasetId: string): Promise<string | null> {
  const [row] = await db
    .select({ actorId: auditEvents.actorId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "dataset"),
        eq(auditEvents.entityId, datasetId),
        eq(auditEvents.action, "dataset.transition"),
        sql`${auditEvents.previousValue}->>'state' = 'provisional'`,
        sql`${auditEvents.newValue}->>'state' = 'under_review'`,
      ),
    )
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(1);
  return row?.actorId ?? null;
}

/** Four-eyes context of the caller on a batch, only when the rule applies to its current state (one audit query at most). */
export async function fourEyesFor(db: Executor, user: SessionUser, dataset: Pick<DatasetRow, "id" | "state">, config: WorkflowConfig): Promise<FourEyesContext | null> {
  if (!config.fourEyes || dataset.state !== "under_review") return null;
  return { actorId: user.id, submittedBy: await datasetSubmitter(db, dataset.id) };
}

/** Whether the caller may record an external regional decision on the batch (ADR-0025). */
export function canRecordRegionalDecision(config: WorkflowConfig, access: DatasetAccess, user: SessionUser): boolean {
  return (
    config.levels === 3 &&
    config.regional.mode === "external" &&
    access.dataset.state === "regional_review" &&
    access.roles.some((r) => REGIONAL_DECISION_ROLES.includes(r)) &&
    can(user, "dataset:transition", access.project)
  );
}

/** Dataset detail with the transitions this caller may perform and what currently blocks validation. */
export function buildDetail(
  view: DatasetView,
  access: DatasetAccess,
  config: WorkflowConfig,
  openThreads: number,
  trust: DatasetTrust,
  eyes: FourEyesContext | null = null,
  user?: SessionUser,
): DatasetDetail {
  const allowed = allowedTransitions(config, access.dataset.state, access.roles, eyes).map((t) => ({ to: t.to, requireReason: t.requireReason }));
  const blockers: DatasetDetail["blockers"] = [];
  if (config.blockOnOpenThreads && openThreads > 0) blockers.push({ code: "unresolved_threads", count: openThreads });
  // The submitter holds a role that could act, but the four-eyes rule keeps the batch out of their hands.
  if (eyes && allowedTransitions(config, access.dataset.state, access.roles).length && !allowed.length) blockers.push({ code: "four_eyes", count: 1 });
  return {
    ...view,
    allowedTransitions: allowed.filter((t) => !(t.to === "validated" && blockers.some((b) => b.code === "unresolved_threads"))),
    blockers,
    exportable: isExportableState(view.state, config),
    workflow: { levels: config.levels, fourEyes: config.fourEyes, regionalMode: config.regional.mode },
    regionalDecisionAllowed: user ? canRecordRegionalDecision(config, access, user) : false,
    anomalies: trust.anomalies,
    composition: trust.composition,
    sources: trust.sources,
  };
}

export async function getDataset(db: Executor, ctx: RequestContext, datasetId: string): Promise<DatasetDetail> {
  const access = await loadDatasetAccess(db, ctx.actor, datasetId);
  const config = await loadWorkflowConfig(db, access.project.id);
  const [open, [view], trust, eyes] = await Promise.all([
    openThreadCount(db, datasetId),
    toDatasetViews(db, [access.dataset], new Map([[access.project.id, access.project.name]])),
    datasetTrust(db, access.dataset),
    fourEyesFor(db, ctx.actor, access.dataset, config),
  ]);
  return buildDetail(view as DatasetView, access, config, open, trust, eyes, ctx.actor);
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

/**
 * Batches whose period overlaps the days asked. A batch without a dated period is kept: it cannot be said to be
 * outside the period, and hiding it would take it out of the validation circuit of the screen.
 */
function periodOverlap(q: { from?: string; to?: string }): SQL[] {
  const out: SQL[] = [];
  if (q.from) out.push(sql`(${datasets.periodEnd} IS NULL OR ${datasets.periodEnd} >= ${q.from}::date)`);
  if (q.to) out.push(sql`(${datasets.periodStart} IS NULL OR ${datasets.periodStart} <= ${q.to}::date)`);
  return out;
}

export async function listDatasets(
  db: Executor,
  user: SessionUser,
  q: { projectId?: string; state?: DatasetState; q?: string; from?: string; to?: string; limit: number; offset: number },
): Promise<{ items: DatasetView[]; total: number }> {
  const vis = await visibilityFilter(db, user, q.projectId);
  if (vis.none) return { items: [], total: 0 };
  const conds: SQL[] = [vis.cond as SQL, ...periodOverlap(q)];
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
export async function datasetSummary(db: Executor, user: SessionUser, projectId?: string, period: { from?: string; to?: string } = {}): Promise<DatasetSummary> {
  const vis = await visibilityFilter(db, user, projectId);
  if (vis.none) return { states: [], avgDaysIngestToPublish: null };
  const scope = and(vis.cond, ...periodOverlap(period));
  const grouped = await db
    .select({ state: datasets.state, datasets: sql<number>`count(distinct ${datasets.id})::int`, submissions: sql<number>`count(${datasetSubmissions.submissionId})::int` })
    .from(datasets)
    .leftJoin(datasetSubmissions, eq(datasetSubmissions.datasetId, datasets.id))
    .where(scope)
    .groupBy(datasets.state);
  const byState = new Map(grouped.map((g) => [g.state, g]));
  const visible = new Set<DatasetState>();
  for (const part of grouped) visible.add(part.state);
  const [avg] = await db
    .select({ days: sql<number | null>`avg(extract(epoch from (${auditEvents.occurredAt} - ${datasets.createdAt})) / 86400.0)::float8` })
    .from(auditEvents)
    .innerJoin(datasets, sql`${datasets.id}::text = ${auditEvents.entityId}`)
    .where(and(eq(auditEvents.entityType, "dataset"), eq(auditEvents.action, "dataset.transition"), sql`${auditEvents.newValue}->>'state' = 'published'`, scope));
  const states = DATASET_STATES.filter((s) => visible.has(s)).map((s) => ({ state: s, datasets: byState.get(s)?.datasets ?? 0, submissions: byState.get(s)?.submissions ?? 0 }));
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

// ------------------------------------------------------------------------------------------------ records

/** Business roles shown for each record on the Validation screen, in display order. */
export const RECORD_ROLES = ["direction", "origin", "destination"] as const;
export type RecordRole = (typeof RECORD_ROLES)[number];
type RecordFieldConfig = Record<RecordRole, string[]> & {
  /** Keys named in `settings.validation.recordFields`: used as given, never filtered out. */
  explicit: Set<string>;
};

/** A business value read from a record payload, with the localised choice label from the form catalog when one exists. */
export interface RecordValue {
  field: string;
  value: string;
  /** Language code -> label, as stored in form_choices; null for free-text answers. */
  label: Record<string, string> | null;
}

export interface DatasetRecordView {
  submissionId: string;
  submittedAt: Date | null;
  eventAt: Date | null;
  /** Normalised monitoring point (sites table), null when the record has none. */
  site: { code: string; name: string } | null;
  direction: RecordValue | null;
  origin: RecordValue | null;
  destination: RecordValue | null;
  commentCount: number;
  openThreads: number;
  /** Quality flags of the record (ADR-0019): metric flags (incomplete, duplicate_suspected), rule flags `<kind>:<field>`, normalisation flags. */
  qualityFlags: string[];
  /** Share of the required questions answered (0..1), null when not computed. */
  completeness: number | null;
  /** Hours between the observation and the submission, null when the observation time is unknown. */
  delayHours: number | null;
  /** Earlier record with the same duplicate signature. */
  duplicateOf: string | null;
}

const MAX_FIELDS_PER_ROLE = 10;
const fieldListSchema = z.array(fieldPathSchema).max(MAX_FIELDS_PER_ROLE);
/** Optional explicit override, `projects.settings.validation.recordFields`: role -> payload keys tried in order. */
const recordFieldsSettingSchema = z.object({ direction: fieldListSchema, origin: fieldListSchema, destination: fieldListSchema }).partial();

/** Fields compared by equality in an indicator filter (where a direction is selected, e.g. `direction = entry`). */
function equalityFields(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { op?: unknown; field?: unknown; conditions?: unknown; condition?: unknown };
  if ((n.op === "eq" || n.op === "in") && typeof n.field === "string") return [n.field];
  if ((n.op === "and" || n.op === "or") && Array.isArray(n.conditions)) return n.conditions.flatMap(equalityFields);
  return [];
}

function breakdownField(definition: unknown): string | null {
  const d = (definition ?? {}) as { kind?: unknown; field?: unknown };
  return d.kind === "breakdown" && typeof d.field === "string" ? d.field : null;
}

const uniq = (list: (string | null | undefined)[]): string[] => [...new Set(list.filter((x): x is string => typeof x === "string" && x !== ""))];

/**
 * Payload keys holding the direction, origin and destination of a record. Nothing is hardcoded: an explicit
 * `settings.validation.recordFields` comes first, then what the project's indicator catalog already says through
 * `settings.analytics.sitePages`: the equality filters of the entries/exits indicators give the direction field,
 * the breakdown field of the origin/destination indicators and the drill-down fields of entries/exits give the
 * origin and destination fields.
 */
async function recordFieldConfig(db: Executor, project: ProjectRow): Promise<RecordFieldConfig> {
  const settings = (project.settings ?? {}) as { validation?: { recordFields?: unknown }; analytics?: { sitePages?: Record<string, unknown> } };
  const explicit = recordFieldsSettingSchema.safeParse(settings.validation?.recordFields ?? {});
  const fromSettings = explicit.success ? explicit.data : {};

  const pages = settings.analytics?.sitePages ?? {};
  const codeOf = (key: string): string | null => (typeof pages[key] === "string" ? (pages[key] as string) : null);
  const codes = uniq([codeOf("entries"), codeOf("exits"), codeOf("origin"), codeOf("destination")]);
  const rows: { code: string; definition: unknown; drilldownFields: string[] }[] = codes.length
    ? await db
        .select({ code: indicators.code, definition: indicators.definition, drilldownFields: indicators.drilldownFields })
        .from(indicators)
        .where(and(eq(indicators.projectId, project.id), inArray(indicators.code, codes)))
    : [];
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const ind = (key: string) => {
    const code = codeOf(key);
    return code ? byCode.get(code) : undefined;
  };
  const entries = ind("entries");
  const exits = ind("exits");
  const definitionFilter = (definition: unknown) => (definition as { filter?: unknown } | null)?.filter;

  const direction = uniq([...(fromSettings.direction ?? []), ...equalityFields(definitionFilter(entries?.definition)), ...equalityFields(definitionFilter(exits?.definition))]);
  const notDirection = (list: string[]) => list.filter((f) => !direction.includes(f));
  return {
    explicit: new Set([...(fromSettings.direction ?? []), ...(fromSettings.origin ?? []), ...(fromSettings.destination ?? [])]),
    direction: direction.slice(0, MAX_FIELDS_PER_ROLE),
    origin: notDirection(uniq([...(fromSettings.origin ?? []), breakdownField(ind("origin")?.definition), ...(entries?.drilldownFields ?? [])])).slice(0, MAX_FIELDS_PER_ROLE),
    destination: notDirection(uniq([...(fromSettings.destination ?? []), breakdownField(ind("destination")?.definition), ...(exits?.drilldownFields ?? [])])).slice(
      0,
      MAX_FIELDS_PER_ROLE,
    ),
  };
}

/** Fields of a form that describe where and when the record was taken, never its origin or destination (forms.normalisation). */
function placeAndTimeFields(normalisation: unknown): string[] {
  const n = (normalisation ?? {}) as { time?: { field?: unknown }; place?: Record<string, unknown> };
  const place = n.place ?? {};
  return uniq([
    typeof n.time?.field === "string" ? n.time.field : null,
    ...["siteField", "regionField", "districtField", "communeField", "geopointField"].map((k) => (typeof place[k] === "string" ? (place[k] as string) : null)),
  ]);
}

function scalarText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * Record-level overview of a dataset for the Validation screen: submission date, normalised monitoring point and the
 * direction, origin and destination answers (field keys from configuration, labels from the form catalog), with comment
 * counters. Only these business values leave the server, never the payload or the respondent identity (R-NF-13).
 */
export async function listDatasetRecords(
  db: Executor,
  user: SessionUser,
  datasetId: string,
  page: { limit: number; offset: number; anomalies?: boolean },
): Promise<{ items: DatasetRecordView[]; total: number }> {
  const { project } = await loadDatasetAccess(db, user, datasetId);
  const config = await recordFieldConfig(db, project);
  const keys = uniq(RECORD_ROLES.flatMap((r) => config[r]));
  const picked = keys.length
    ? sql<Record<string, unknown> | null>`jsonb_build_object(${sql.join(
        keys.map((k) => sql`${k}::text, ${submissions.payload} -> ${k}::text`),
        sql`, `,
      )})`
    : sql<Record<string, unknown> | null>`NULL::jsonb`;

  // Usable records only (ADR-0010): a superseded revision or a submission deleted in KoBo is not part of the batch; a link
  // to an id never ingested is still listed. The join goes through submission_keys so that submitted_at prunes partitions.
  const where = and(
    eq(datasetSubmissions.datasetId, datasetId),
    sql`(${submissions.id} IS NULL OR (${submissions.supersededBy} IS NULL AND ${submissions.koboDeletedAt} IS NULL))`,
    ...(page.anomalies ? [hasAnomaly(sql`${submissions.qualityFlags}`)] : []),
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        submissionId: datasetSubmissions.submissionId,
        submittedAt: submissions.submittedAt,
        eventAt: submissions.eventAt,
        formId: submissions.formId,
        formVersionId: submissions.formVersionId,
        siteCode: sites.code,
        siteName: sites.name,
        values: picked,
        qualityFlags: submissions.qualityFlags,
        completeness: submissions.completeness,
        delayHours: submissions.delayHours,
        duplicateOf: submissions.duplicateOf,
      })
      .from(datasetSubmissions)
      .leftJoin(submissionKeys, eq(submissionKeys.id, datasetSubmissions.submissionId))
      .leftJoin(submissions, and(eq(submissions.id, submissionKeys.id), eq(submissions.submittedAt, submissionKeys.submittedAt)))
      .leftJoin(sites, eq(sites.id, submissions.siteId))
      .where(where)
      .orderBy(asc(submissions.submittedAt), asc(datasetSubmissions.submissionId))
      .limit(page.limit)
      .offset(page.offset),
    db
      .select({ n: count() })
      .from(datasetSubmissions)
      .leftJoin(submissionKeys, eq(submissionKeys.id, datasetSubmissions.submissionId))
      .leftJoin(submissions, and(eq(submissions.id, submissionKeys.id), eq(submissions.submittedAt, submissionKeys.submittedAt)))
      .where(where),
  ]);
  if (!rows.length) return { items: [], total: Number(total?.n ?? 0) };

  const ids = rows.map((r) => r.submissionId);
  const formIds = uniq(rows.map((r) => r.formId));
  const versionIds = uniq(rows.map((r) => r.formVersionId));
  const [counters, formRows, fieldRows] = await Promise.all([
    db
      .select({
        submissionId: comments.submissionId,
        commentCount: sql<number>`count(*)::int`,
        openThreads: sql<number>`(count(*) filter (where ${comments.parentId} is null and ${comments.resolvedAt} is null))::int`,
      })
      .from(comments)
      .where(and(eq(comments.datasetId, datasetId), inArray(comments.submissionId, ids)))
      .groupBy(comments.submissionId),
    formIds.length
      ? db.select({ id: forms.id, normalisation: forms.normalisation }).from(forms).where(inArray(forms.id, formIds))
      : Promise.resolve([] as { id: string; normalisation: unknown }[]),
    versionIds.length && keys.length
      ? db
          .select({ versionId: formFields.formVersionId, path: formFields.path, name: formFields.name, list: formFields.choiceList })
          .from(formFields)
          .where(and(inArray(formFields.formVersionId, versionIds), or(inArray(formFields.path, keys), inArray(formFields.name, keys))))
      : Promise.resolve([] as { versionId: string; path: string; name: string; list: string | null }[]),
  ]);

  // Choice labels of the fields in play, per form version (a choice list may differ between versions).
  const listOf = new Map<string, string>();
  for (const f of fieldRows) {
    if (!f.list) continue;
    listOf.set(`${f.versionId}|${f.path}`, f.list);
    if (!listOf.has(`${f.versionId}|${f.name}`)) listOf.set(`${f.versionId}|${f.name}`, f.list);
  }
  const lists = uniq([...listOf.values()]);
  const choiceRows: { versionId: string; listName: string; name: string; label: unknown }[] =
    lists.length && versionIds.length
      ? await db
          .select({ versionId: formChoices.formVersionId, listName: formChoices.listName, name: formChoices.name, label: formChoices.label })
          .from(formChoices)
          .where(and(inArray(formChoices.formVersionId, versionIds), inArray(formChoices.listName, lists)))
      : [];
  const choiceLabel = new Map(choiceRows.map((c) => [`${c.versionId}|${c.listName}|${c.name}`, c.label as Record<string, string>]));

  const excluded = new Map(formRows.map((f) => [f.id, placeAndTimeFields(f.normalisation)]));
  const counts = new Map(counters.map((c) => [c.submissionId, c]));

  const items = rows.map((r): DatasetRecordView => {
    const values = r.values ?? {};
    const skip = (r.formId ? excluded.get(r.formId) : undefined) ?? [];
    const pick = (role: RecordRole): RecordValue | null => {
      for (const field of config[role]) {
        if (skip.includes(field) && !config.explicit.has(field)) continue;
        const value = scalarText(values[field]);
        if (value === null) continue;
        const list = r.formVersionId ? listOf.get(`${r.formVersionId}|${field}`) : undefined;
        const label = list ? (choiceLabel.get(`${r.formVersionId}|${list}|${value}`) ?? null) : null;
        return { field, value, label: label && Object.keys(label).length ? label : null };
      }
      return null;
    };
    const c = counts.get(r.submissionId);
    return {
      submissionId: r.submissionId,
      submittedAt: r.submittedAt,
      eventAt: r.eventAt,
      site: r.siteCode && r.siteName ? { code: r.siteCode, name: r.siteName } : null,
      direction: pick("direction"),
      origin: pick("origin"),
      destination: pick("destination"),
      commentCount: c?.commentCount ?? 0,
      openThreads: c?.openThreads ?? 0,
      qualityFlags: r.qualityFlags ?? [],
      completeness: r.completeness === null || r.completeness === undefined ? null : Number(r.completeness),
      delayHours: r.delayHours === null || r.delayHours === undefined ? null : Number(r.delayHours),
      duplicateOf: r.duplicateOf ?? null,
    };
  });
  return { items, total: Number(total?.n ?? 0) };
}

// ------------------------------------------------------------------------------------------------ regional export (ADR-0025)

/** Largest batch handed over to the external regional tool in one file. */
export const REGIONAL_EXPORT_MAX_RECORDS = 50_000;
const REGIONAL_EXPORT_PAGE = 500;

export interface RegionalExport {
  dataset: DatasetView;
  records: DatasetRecordView[];
  /** True when the batch holds more records than REGIONAL_EXPORT_MAX_RECORDS (the file is truncated). */
  truncated: boolean;
}

/**
 * Records of a batch in regional review, for the hand-over to the external regional tool (`regional.mode = "external"`).
 * Same columns as the Validation screen (no payload, no respondent identity, R-NF-13). Allowed to the roles that may
 * record the regional decision and to the regional reviewer; audited (`dataset.regional_export`). Refused outside the
 * external mode or when the batch is not in `regional_review`, because that data is not exportable (R-VW-4).
 */
export async function exportDatasetForRegionalReview(db: Db, ctx: RequestContext, datasetId: string): Promise<RegionalExport> {
  const access = await loadDatasetAccess(db, ctx.actor, datasetId, { action: "dataset:transition" });
  const { dataset, project, roles } = access;
  const config = await loadWorkflowConfig(db, project.id);
  if (config.levels !== 3 || config.regional.mode !== "external") {
    throw new ServiceError("forbidden", "The regional level of this project is not performed in an external tool", { reason: "regional_mode" });
  }
  if (dataset.state !== "regional_review") {
    throw new ServiceError("invalid_transition", "Only a batch in regional review can be handed over", { from: dataset.state });
  }
  if (!roles.some((r) => REGIONAL_DECISION_ROLES.includes(r) || r === "regional_reviewer")) throw new ServiceError("forbidden", "Not allowed");

  const records: DatasetRecordView[] = [];
  let offset = 0;
  let total = 0;
  for (;;) {
    const page = await listDatasetRecords(db, ctx.actor, datasetId, { limit: REGIONAL_EXPORT_PAGE, offset });
    total = page.total;
    records.push(...page.items);
    offset += page.items.length;
    if (page.items.length < REGIONAL_EXPORT_PAGE || offset >= total || offset >= REGIONAL_EXPORT_MAX_RECORDS) break;
  }
  const [view] = await toDatasetViews(db, [dataset], new Map([[project.id, project.name]]));
  await recordAudit(db, {
    actor: auditActor(ctx.actor),
    countryId: project.countryId,
    projectId: project.id,
    action: "dataset.regional_export",
    entityType: "dataset",
    entityId: dataset.id,
    next: { state: dataset.state, records: records.length, total, mode: config.regional.mode },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  return { dataset: view as DatasetView, records, truncated: total > records.length };
}

// ------------------------------------------------------------------------------------------------ history

export interface DatasetHistoryEvent {
  at: Date;
  /** Display name of the actor (email when the account no longer exists); null for system actions. */
  actor: string | null;
  action: string;
  from: string | null;
  to: string | null;
  reason: string | null;
  details: unknown;
  /** True for the entry rebuilt from the dataset row when the audit log holds no transition for it (nor a creation in its current state). */
  derived?: boolean;
}

/**
 * Dataset history (R-AC-3): who moved it where, when and why, read from the append-only audit log, newest first.
 * A dataset whose state was set without any audited transition (data loaded before the transition events existed)
 * still shows its current state, flagged `derived`, so the history never contradicts the state tag.
 */
export async function datasetHistory(db: Executor, user: SessionUser, datasetId: string): Promise<DatasetHistoryEvent[]> {
  const { dataset } = await loadDatasetAccess(db, user, datasetId);
  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "dataset"), eq(auditEvents.entityId, datasetId)))
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id));
  const names = await userNames(db, [...rows.map((r) => r.actorId), dataset.lastActionBy]);
  const items: DatasetHistoryEvent[] = rows.map((r) => {
    const prev = (r.previousValue ?? {}) as { state?: string };
    const next = (r.newValue ?? {}) as { state?: string; reason?: string | null };
    return {
      at: r.occurredAt,
      actor: (r.actorId ? names.get(r.actorId) : undefined) ?? r.actorEmail,
      action: r.action,
      from: prev.state ?? null,
      to: next.state ?? null,
      reason: next.reason ?? null,
      details: r.newValue,
    };
  });
  // A batch created by the batching rule may start in another state than `ingested`: its creation event says which.
  const creation = rows.find((r) => r.action === "dataset.create" || r.action === "dataset.auto_create");
  const initialState = ((creation?.newValue ?? {}) as { state?: string }).state ?? "ingested";
  if (dataset.state !== initialState && !rows.some((r) => r.action === "dataset.transition")) {
    items.push({
      at: dataset.stateChangedAt,
      actor: dataset.lastActionBy ? (names.get(dataset.lastActionBy) ?? null) : null,
      action: "dataset.state_current",
      from: null,
      to: dataset.state,
      reason: null,
      details: null,
      derived: true,
    });
    items.sort((a, b) => b.at.getTime() - a.at.getTime());
  }
  return items;
}

// ------------------------------------------------------------------------------------------------ snapshots

export interface SnapshotView {
  id: number;
  state: DatasetState;
  count: number;
  sha256: string;
  trigger: string;
  createdAt: Date;
  createdBy: string | null;
  submissionIds?: string[];
}

/** Snapshots of a batch, newest first (data:read on the project, state visible to the caller). */
export async function listDatasetSnapshots(db: Executor, user: SessionUser, datasetId: string, opts: { withIds?: boolean } = {}): Promise<SnapshotView[]> {
  await loadDatasetAccess(db, user, datasetId);
  const rows = await db
    .select({
      id: datasetSnapshots.id,
      state: datasetSnapshots.state,
      count: datasetSnapshots.submissionCount,
      sha256: datasetSnapshots.sha256,
      trigger: datasetSnapshots.trigger,
      createdAt: datasetSnapshots.createdAt,
      createdBy: users.name,
      // The id arrays can be large: read only when asked.
      submissionIds: sql<string[] | null>`${opts.withIds ? sql`${datasetSnapshots.submissionIds}::text[]` : sql`NULL::text[]`}`,
    })
    .from(datasetSnapshots)
    .leftJoin(users, eq(users.id, datasetSnapshots.createdBy))
    .where(eq(datasetSnapshots.datasetId, datasetId))
    .orderBy(desc(datasetSnapshots.createdAt), desc(datasetSnapshots.id));
  return rows.map(({ submissionIds, ...r }) => ({ ...r, ...(opts.withIds ? { submissionIds: submissionIds ?? [] } : {}) }));
}
