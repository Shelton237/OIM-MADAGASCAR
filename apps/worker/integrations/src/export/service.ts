import { and, desc, eq, inArray, lte, or, sql } from "drizzle-orm";
import {
  auditActor,
  compositionsForScope,
  exportJobs,
  exportLedger,
  exportMappings,
  exportTargets,
  exportUnitMappings,
  getExportableStates,
  projects,
  recordAudit,
  ServiceError,
  users,
  type Db,
  type ExportJobRow,
  type ExportTargetRow,
  type RequestContext,
} from "@mdp/db";
import {
  createExportTargetSchema,
  DEFAULT_EXPORTABLE_STATES,
  exportScheduleSchema,
  type DatasetState,
  type ExportMappingInput,
  type ExportSchedule,
  type ReportPeriod,
  type updateExportTargetSchema,
  type createExportJobSchema,
} from "@mdp/shared";
import type { z } from "zod";
import { decryptSecret, encryptSecret, secretHint, sha256, stableStringify } from "../crypto";
import { fail, notFound } from "../errors";
import { minCellSizeOf } from "../ai/service";
import { getProviders } from "../providers";
import { assertOutboundUrl, guardedFetchFor, type FetchLike } from "../urls";
import { getConnector } from "./connectors/registry";
import { formatPeriodId, missedPeriods, nextRunAfter, periodMatchesType } from "./periods";
import { buildPoints, type ExportPoint, type MappingConfig } from "./points";
import { preflightFromConfigIssues, preflightOffline, preflightRefusal } from "./preflight";
import type { Dhis2Config } from "./connectors/dhis2";
import type { ExportConnector, ExportKey, SendContext } from "./connectors/types";

export interface ExportDeps {
  fetch: FetchLike;
  now: () => Date;
}
/** The default fetch checks the target host (no private address) and never follows a redirect (ADR-0022). */
export const defaultExportDeps: ExportDeps = { fetch: guardedFetchFor("Export target URL"), now: () => new Date() };

type TargetInput = z.input<typeof createExportTargetSchema>;
type TargetUpdate = z.infer<typeof updateExportTargetSchema>;
type JobInput = z.infer<typeof createExportJobSchema>;

/** Public shape of a target: the secret is never included, only whether it is set. */
export function targetView(t: ExportTargetRow, mappingCount?: number) {
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    projectId: t.projectId,
    config: t.config,
    secretSet: Boolean(t.secretEncrypted),
    secretHint: t.secretHint,
    exportableStates: t.exportableStates,
    trigger: t.trigger,
    schedule: t.schedule,
    nextRunAt: t.nextRunAt,
    enabled: t.enabled,
    liveEnabled: t.liveEnabled,
    ...(mappingCount !== undefined ? { mappingCount } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

export function jobView(j: ExportJobRow, opts: { payload?: boolean } = {}) {
  return {
    id: j.id,
    targetId: j.targetId,
    projectId: j.projectId,
    trigger: j.trigger,
    mode: j.mode,
    scope: j.scope,
    status: j.status,
    retryOf: j.retryOf,
    payloadSha256: j.payloadSha256,
    rowCount: j.rowCount,
    excludedCount: j.excludedCount,
    summary: j.summary,
    hasArtifact: Boolean(j.artifactName),
    artifactName: j.artifactName,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    nextAttemptAt: j.nextAttemptAt,
    error: j.error,
    requestedBy: j.requestedBy,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    ...(opts.payload ? { payload: j.payload } : {}),
  };
}

function validateTargetConfig(kind: string, config: unknown) {
  const parsed = getConnector(kind).configSchema.safeParse(config);
  if (!parsed.success) {
    throw fail("invalid_config", "validation_failed", "Invalid connector configuration", parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
  }
  const url = (parsed.data as { baseUrl?: string }).baseUrl;
  // Checked when saved (scheme, embedded credentials, literal private address); the host is resolved before each call.
  if (url) assertOutboundUrl(url, "Target URL");
  return { data: parsed.data as Record<string, unknown>, url };
}

type ConfigIssue = { path: PropertyKey[]; message: string };

/** Stored configuration read again with the current connector schema; never throws. */
export function parseTargetConfig(connector: ExportConnector<unknown>, config: unknown): { ok: true; data: unknown } | { ok: false; issues: ConfigIssue[] } {
  const parsed = connector.configSchema.safeParse(config);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })) };
}

const describeIssues = (issues: ConfigIssue[]) => issues.map((i) => `${i.path.map(String).join(".") || "config"}: ${i.message}`).join("; ");

/**
 * A scheduled target exports the last complete period of the schedule's type: it must be the target's own period type
 * (P-OFF-07), otherwise every scheduled job would be refused for a period mismatch (AUD-02).
 */
function checkSchedulePeriod(kind: string, config: unknown, trigger: string, schedule: ExportSchedule | null) {
  if (trigger !== "scheduled" || !schedule) return;
  const connector = getConnector(kind);
  const parsed = parseTargetConfig(connector, config);
  if (!parsed.ok) return;
  const expected = connector.periodType(parsed.data);
  const scheduled = exportScheduleSchema.parse(schedule).periodType;
  if (expected && expected !== scheduled) {
    throw fail("schedule_period_mismatch", "validation_failed", `The schedule exports ${scheduled} periods but the target expects ${expected} periods`, {
      schedulePeriodType: scheduled,
      periodType: expected,
    });
  }
}

/** Scheme, host and port of a target URL, null when the connector has none (flat file). */
export function targetOrigin(config: unknown): string | null {
  const url = (config as { baseUrl?: unknown } | null)?.baseUrl;
  if (typeof url !== "string") return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

async function assertProjectOfCountry(db: Db, countryId: string, projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  const [p] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.countryId, countryId)));
  if (!p) throw notFound("Project");
}

export async function loadTarget(db: Db, id: string, countryId: string): Promise<ExportTargetRow> {
  const [t] = await db.select().from(exportTargets).where(and(eq(exportTargets.id, id), eq(exportTargets.countryId, countryId)));
  if (!t) throw notFound("Export target");
  return t;
}

export async function listTargets(db: Db, countryId: string) {
  const rows = await db.select().from(exportTargets).where(eq(exportTargets.countryId, countryId)).orderBy(exportTargets.name);
  const counts = await db
    .select({ targetId: exportMappings.targetId, n: sql<number>`count(*)::int` })
    .from(exportMappings)
    .groupBy(exportMappings.targetId);
  const byTarget = new Map(counts.map((c) => [c.targetId, c.n]));
  return rows.map((t) => targetView(t, byTarget.get(t.id) ?? 0));
}

function initialNextRun(trigger: string, schedule: ExportSchedule | null, now: Date): Date | null {
  return trigger === "scheduled" && schedule ? nextRunAfter(schedule, now) : null;
}

function checkTrigger(trigger: string, schedule: unknown) {
  if (trigger === "scheduled" && !schedule) throw fail("schedule_required", "validation_failed", "A schedule is required for the scheduled trigger");
}

export async function createTarget(db: Db, ctx: RequestContext, raw: TargetInput, deps: ExportDeps = defaultExportDeps) {
  const input = createExportTargetSchema.parse(raw);
  const { data: config } = validateTargetConfig(input.kind, input.config);
  checkTrigger(input.trigger, input.schedule);
  checkSchedulePeriod(input.kind, config, input.trigger, input.schedule);
  await assertProjectOfCountry(db, ctx.actor.countryId, input.projectId);
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(exportTargets)
        .values({
          countryId: ctx.actor.countryId,
          projectId: input.projectId,
          name: input.name,
          kind: input.kind,
          config,
          secretEncrypted: input.secret ? encryptSecret(input.secret) : null,
          secretHint: input.secret ? secretHint(input.secret) : null,
          exportableStates: input.exportableStates,
          trigger: input.trigger,
          schedule: input.schedule,
          nextRunAt: initialNextRun(input.trigger, input.schedule, deps.now()),
          enabled: input.enabled,
          liveEnabled: input.liveEnabled,
          createdBy: ctx.actor.id,
        })
        .returning();
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId: ctx.actor.countryId,
        projectId: input.projectId,
        action: "export_target.create",
        entityType: "export_target",
        entityId: row!.id,
        next: { ...targetView(row!), config },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return targetView(row!, 0);
    });
  } catch (err) {
    if ((err as { code?: string; cause?: { code?: string } }).code === "23505" || (err as { cause?: { code?: string } }).cause?.code === "23505") {
      throw new ServiceError("conflict", "A target with this name already exists");
    }
    throw err;
  }
}

/**
 * Security: the stored secret is bound to the origin (scheme, host, port) of the target URL. When a change of
 * configuration moves the target to another origin while a secret is stored, the same request must carry a new secret
 * (or null to remove it), otherwise 422 `credentials_required`: an old secret is never sent to a new host. The project,
 * as at creation, must belong to the administrator's country.
 */
export async function updateTarget(db: Db, ctx: RequestContext, id: string, input: TargetUpdate, deps: ExportDeps = defaultExportDeps) {
  const current = await loadTarget(db, id, ctx.actor.countryId);
  const patch: Partial<typeof exportTargets.$inferInsert> = { updatedAt: deps.now() };
  if (input.name !== undefined) patch.name = input.name;
  if (input.projectId !== undefined) {
    await assertProjectOfCountry(db, ctx.actor.countryId, input.projectId);
    patch.projectId = input.projectId;
  }
  if (input.config !== undefined) {
    patch.config = validateTargetConfig(current.kind, input.config).data;
    const before = targetOrigin(current.config);
    const after = targetOrigin(patch.config);
    if (current.secretEncrypted && input.secret === undefined && before !== after) {
      throw fail("credentials_required", "validation_failed", "The target URL moved to another origin: enter the secret again (or remove it) in the same request", {
        previousOrigin: before,
        origin: after,
      });
    }
  }
  if (input.secret !== undefined) {
    patch.secretEncrypted = input.secret ? encryptSecret(input.secret) : null;
    patch.secretHint = input.secret ? secretHint(input.secret) : null;
  }
  if (input.exportableStates !== undefined) patch.exportableStates = input.exportableStates;
  if (input.trigger !== undefined) patch.trigger = input.trigger;
  if (input.schedule !== undefined) patch.schedule = input.schedule;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.liveEnabled !== undefined) patch.liveEnabled = input.liveEnabled;
  const trigger = patch.trigger ?? current.trigger;
  const schedule = (patch.schedule !== undefined ? patch.schedule : current.schedule) as ExportSchedule | null;
  checkTrigger(trigger, schedule);
  if (schedule) exportScheduleSchema.parse(schedule);
  if (input.trigger !== undefined || input.schedule !== undefined || input.config !== undefined) {
    checkSchedulePeriod(current.kind, patch.config ?? current.config, trigger, schedule);
  }
  patch.nextRunAt = initialNextRun(trigger, schedule, deps.now());
  return db.transaction(async (tx) => {
    const [row] = await tx.update(exportTargets).set(patch).where(eq(exportTargets.id, id)).returning();
    const secretChanged = input.secret !== undefined;
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: row!.projectId,
      action: "export_target.update",
      entityType: "export_target",
      entityId: id,
      previous: targetView(current),
      next: { ...targetView(row!), secretChanged },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return targetView(row!);
  });
}

// ------------------------------------------------------------------ mappings (R-IO-5)

export async function getMappings(db: Db, ctx: { actor: { countryId: string } }, targetId: string) {
  await loadTarget(db, targetId, ctx.actor.countryId);
  const rows = await db.select().from(exportMappings).where(eq(exportMappings.targetId, targetId)).orderBy(exportMappings.indicatorCode);
  return rows.map((m) => ({
    indicatorCode: m.indicatorCode,
    targetElement: m.targetElement,
    targetOptions: m.targetOptions,
    transform: m.transform,
    enabled: m.enabled,
  }));
}

export async function putMappings(db: Db, ctx: RequestContext, targetId: string, mappings: ExportMappingInput[]) {
  const target = await loadTarget(db, targetId, ctx.actor.countryId);
  const codes = mappings.map((m) => m.indicatorCode);
  if (new Set(codes).size !== codes.length) throw fail("duplicate_mapping", "validation_failed", "An indicator can be mapped once per target");
  // AUD-05 / AUD-06: identifiers the target would reject and free option keys (which would hide a duplicate) are refused.
  const mappingIssues = getConnector(target.kind).checkMappings?.(mappings) ?? [];
  if (mappingIssues.length) throw fail("invalid_mapping", "validation_failed", `${mappingIssues.length} mapping value(s) the target would reject`, mappingIssues);
  const targets = mappings.filter((m) => m.enabled !== false).map((m) => targetKeyOf(m.targetElement, m.targetOptions ?? {}));
  if (new Set(targets).size !== targets.length) {
    throw fail("duplicate_mapping", "validation_failed", "Two indicators cannot be mapped to the same target element and options");
  }
  const previous = await getMappings(db, ctx, targetId);
  await db.transaction(async (tx) => {
    await tx.delete(exportMappings).where(eq(exportMappings.targetId, targetId));
    if (mappings.length) {
      await tx.insert(exportMappings).values(
        mappings.map((m) => ({
          targetId,
          indicatorCode: m.indicatorCode,
          targetElement: m.targetElement,
          targetOptions: m.targetOptions,
          transform: m.transform,
          enabled: m.enabled,
        })),
      );
    }
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: target.projectId,
      action: "export_mapping.replace",
      entityType: "export_target",
      entityId: targetId,
      previous: { mappings: previous },
      next: { mappings },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return getMappings(db, ctx, targetId);
}

export async function getUnitMappings(db: Db, countryId: string, targetId: string) {
  await loadTarget(db, targetId, countryId);
  return db.select({ unitCode: exportUnitMappings.unitCode, targetUnit: exportUnitMappings.targetUnit }).from(exportUnitMappings).where(eq(exportUnitMappings.targetId, targetId)).orderBy(exportUnitMappings.unitCode);
}

/** Identity of a target data element with its options, independent of the order of the options. */
function targetKeyOf(element: string, options: Record<string, string>): string {
  return `${element}|${JSON.stringify(Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)))}`;
}

export async function putUnitMappings(db: Db, ctx: RequestContext, targetId: string, items: { unitCode: string; targetUnit: string }[]) {
  const target = await loadTarget(db, targetId, ctx.actor.countryId);
  if (new Set(items.map((i) => i.unitCode)).size !== items.length) throw fail("duplicate_mapping", "validation_failed", "A unit can be mapped once per target");
  if (new Set(items.map((i) => i.targetUnit)).size !== items.length) {
    throw fail("duplicate_mapping", "validation_failed", "Two units cannot be mapped to the same target unit");
  }
  const unitIssues = getConnector(target.kind).checkUnitMappings?.(items) ?? [];
  if (unitIssues.length) throw fail("invalid_mapping", "validation_failed", `${unitIssues.length} unit identifier(s) the target would reject`, unitIssues);
  const previousCount = (await getUnitMappings(db, ctx.actor.countryId, targetId)).length;
  await db.transaction(async (tx) => {
    await tx.delete(exportUnitMappings).where(eq(exportUnitMappings.targetId, targetId));
    if (items.length) await tx.insert(exportUnitMappings).values(items.map((i) => ({ targetId, ...i })));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: target.projectId,
      action: "export_unit_mapping.replace",
      entityType: "export_target",
      entityId: targetId,
      previous: { count: previousCount },
      next: { count: items.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return getUnitMappings(db, ctx.actor.countryId, targetId);
}

export async function testTargetConnection(db: Db, ctx: RequestContext, targetId: string, deps: ExportDeps = defaultExportDeps) {
  const target = await loadTarget(db, targetId, ctx.actor.countryId);
  const connector = getConnector(target.kind);
  if (!connector.testConnection) return { ok: true, detail: "No connection test for this connector" };
  const parsed = parseTargetConfig(connector, target.config);
  if (!parsed.ok) return { ok: false, detail: `Invalid connector configuration: ${describeIssues(parsed.issues)}` };
  const config = parsed.data;
  const result = await connector.testConnection({
    config,
    secret: target.secretEncrypted ? decryptSecret(target.secretEncrypted) : null,
    fetch: deps.fetch,
  });
  await recordAudit(db, {
    actor: auditActor(ctx.actor),
    countryId: ctx.actor.countryId,
    projectId: target.projectId,
    action: "export_target.test",
    entityType: "export_target",
    entityId: targetId,
    next: { ok: result.ok },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  return result;
}

// ------------------------------------------------------------------ jobs

/** Target list, intersected with the project workflow configuration (R-VW-4, backend-core) and the provider's own view. */
async function effectiveStates(db: Db, target: ExportTargetRow, projectId: string): Promise<DatasetState[]> {
  let states = target.exportableStates as DatasetState[];
  const fromWorkflow = await getExportableStates(db, projectId);
  states = states.filter((s) => fromWorkflow.includes(s));
  const fromProvider = await getProviders().batches.getProjectExportableStates?.(projectId);
  return fromProvider ? states.filter((s) => fromProvider.includes(s)) : states;
}

function idempotencyKey(targetId: string, input: { projectId: string; period: ReportPeriod; unitCodes?: string[]; states: string[]; mode: string }): string {
  return sha256(
    stableStringify({
      targetId,
      projectId: input.projectId,
      period: [input.period.start, input.period.end],
      units: input.unitCodes ? [...input.unitCodes].sort() : null,
      states: [...input.states].sort(),
      mode: input.mode,
    }),
  );
}

/**
 * Creates a job (manual, scheduled or on publish). Permission is checked by the caller (export:run on the project).
 * Refuses states that may not leave the platform (R-VW-4) and live sends while the target is not validated.
 */
export async function createExportJob(
  db: Db,
  ctx: RequestContext,
  input: JobInput,
  opts: { trigger?: "manual" | "scheduled" | "on_publish" } = {},
) {
  const target = await loadTarget(db, input.targetId, ctx.actor.countryId);
  if (target.projectId && target.projectId !== input.projectId) throw fail("wrong_project", "validation_failed", "This target belongs to another project");
  if (!target.enabled) throw fail("target_disabled", "conflict", "The export target is disabled");
  if (input.mode === "live" && !target.liveEnabled) {
    throw fail("live_disabled", "conflict", "Live transmission is not enabled for this target; run a dry-run");
  }
  const connector = getConnector(target.kind);
  const parsedConfig = parseTargetConfig(connector, target.config);
  if (!parsedConfig.ok) throw fail("invalid_config", "validation_failed", "Invalid connector configuration", parsedConfig.issues);
  // AUD-02: a period that is not exactly one period of the target's type is refused, never relabelled.
  const targetPeriodType = connector.periodType(parsedConfig.data);
  if (targetPeriodType && !periodMatchesType(input.period, targetPeriodType)) {
    throw fail("period_mismatch_target", "validation_failed", `The period ${input.period.start} to ${input.period.end} is not exactly one ${targetPeriodType} period, as the target expects`, {
      periodType: targetPeriodType,
      period: { start: input.period.start, end: input.period.end },
    });
  }
  const allowed = await effectiveStates(db, target, input.projectId);
  const states = input.states ?? allowed;
  const refused = states.filter((s) => !allowed.includes(s));
  if (refused.length) {
    throw fail("state_not_exportable", "validation_failed", "Some requested data states may not be exported", { refused, exportable: allowed });
  }
  const key = idempotencyKey(target.id, { ...input, states });
  if (!input.force) {
    const [inflight] = await db
      .select()
      .from(exportJobs)
      .where(and(eq(exportJobs.targetId, target.id), eq(exportJobs.idempotencyKey, key), inArray(exportJobs.status, ["queued", "running", "retry_wait"])));
    if (inflight) return { job: jobView(inflight), duplicateOf: inflight.id };
  }
  const job = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(exportJobs)
      .values({
        countryId: target.countryId,
        targetId: target.id,
        projectId: input.projectId,
        trigger: opts.trigger ?? "manual",
        mode: input.mode,
        scope: { period: input.period, unitCodes: input.unitCodes ?? null, states, force: input.force },
        idempotencyKey: key,
        requestedBy: ctx.actor.id,
      })
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: target.countryId,
      projectId: input.projectId,
      action: input.mode === "dry_run" ? "export.dry_run.request" : "export.job.request",
      entityType: "export_job",
      entityId: row!.id,
      next: { targetId: target.id, targetName: target.name, mode: input.mode, period: input.period, states, trigger: row!.trigger },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return row!;
  });
  return { job: jobView(job), duplicateOf: null as string | null };
}

export async function retryExportJob(db: Db, ctx: RequestContext, jobId: string) {
  const [old] = await db.select().from(exportJobs).where(and(eq(exportJobs.id, jobId), eq(exportJobs.countryId, ctx.actor.countryId)));
  if (!old) throw notFound("Export job");
  if (!["failed", "partial", "refused"].includes(old.status)) throw fail("not_retryable", "conflict", `A job in status ${old.status} cannot be retried`);
  const scope = old.scope as { period: ReportPeriod; unitCodes: string[] | null; states: DatasetState[] };
  const { job } = await createExportJob(db, ctx, {
    targetId: old.targetId,
    projectId: old.projectId,
    period: scope.period,
    unitCodes: scope.unitCodes ?? undefined,
    states: scope.states,
    mode: old.mode as "dry_run" | "live",
    force: true,
  }, { trigger: old.trigger as "manual" });
  await db.update(exportJobs).set({ retryOf: old.id }).where(eq(exportJobs.id, job.id));
  return { ...job, retryOf: old.id };
}

export async function getJob(db: Db, countryId: string, id: string): Promise<ExportJobRow> {
  const [j] = await db.select().from(exportJobs).where(and(eq(exportJobs.id, id), eq(exportJobs.countryId, countryId)));
  if (!j) throw notFound("Export job");
  return j;
}

export async function listJobs(db: Db, countryId: string, f: { targetId?: string; projectIds: string[] | "all"; limit?: number; offset?: number }) {
  const conds = [eq(exportJobs.countryId, countryId)];
  if (f.targetId) conds.push(eq(exportJobs.targetId, f.targetId));
  if (f.projectIds !== "all") conds.push(f.projectIds.length ? inArray(exportJobs.projectId, f.projectIds) : sql`false`);
  const rows = await db.select().from(exportJobs).where(and(...conds)).orderBy(desc(exportJobs.createdAt)).limit(Math.min(f.limit ?? 50, 200)).offset(f.offset ?? 0);
  return rows.map((j) => jobView(j));
}

// ------------------------------------------------------------------ worker side

const BACKOFF_SECONDS = [30, 120, 600, 1800, 3600];
const STALE_RUNNING_MINUTES = 15;

async function claimJob(db: Db, now: Date): Promise<ExportJobRow | null> {
  return db.transaction(async (tx) => {
    const stale = new Date(now.getTime() - STALE_RUNNING_MINUTES * 60_000);
    const [pick] = await tx
      .select({ id: exportJobs.id })
      .from(exportJobs)
      .where(
        or(
          and(inArray(exportJobs.status, ["queued", "retry_wait"]), lte(exportJobs.nextAttemptAt, now)),
          and(eq(exportJobs.status, "running"), lte(exportJobs.startedAt, stale)),
        ),
      )
      .orderBy(exportJobs.nextAttemptAt, exportJobs.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!pick) return null;
    const [row] = await tx
      .update(exportJobs)
      .set({ status: "running", startedAt: now, attempts: sql`${exportJobs.attempts} + 1` })
      .where(eq(exportJobs.id, pick.id))
      .returning();
    return row ?? null;
  });
}

/** Claims and executes one job. Returns its id, or null when nothing is due. */
export async function processNextExportJob(db: Db, deps: ExportDeps = defaultExportDeps): Promise<string | null> {
  const job = await claimJob(db, deps.now());
  if (!job) return null;
  try {
    await executeJob(db, job, deps);
  } catch (err) {
    await finish(db, job, deps, { status: "failed", error: `Unexpected error: ${(err as Error).message}`.slice(0, 500) });
  }
  return job.id;
}

interface Outcome {
  status: ExportJobRow["status"];
  error?: string | null;
  payload?: unknown;
  payloadSha256?: string;
  rowCount?: number;
  excludedCount?: number;
  summary?: unknown;
  artifact?: { name: string; type: string; data: Buffer };
  retryWait?: boolean;
  /** Batches whose records feed the exported values, with their composition sha256 (traceability, ADR-0019). */
  datasets?: { id: string; code: string; state: string; sha256: string }[];
}

async function finish(db: Db, job: ExportJobRow, deps: ExportDeps, o: Outcome, ledger: { key: string; hash: string }[] = [], retracted: string[] = []) {
  const now = deps.now();
  await db.transaction(async (tx) => {
    const wait = o.retryWait ? BACKOFF_SECONDS[Math.min(job.attempts - 1, BACKOFF_SECONDS.length - 1)]! : 0;
    await tx
      .update(exportJobs)
      .set({
        status: o.status,
        error: o.error ?? null,
        ...(o.payload !== undefined ? { payload: o.payload } : {}),
        ...(o.payloadSha256 ? { payloadSha256: o.payloadSha256 } : {}),
        ...(o.rowCount !== undefined ? { rowCount: o.rowCount } : {}),
        ...(o.excludedCount !== undefined ? { excludedCount: o.excludedCount } : {}),
        ...(o.summary !== undefined ? { summary: o.datasets && o.summary && typeof o.summary === "object" ? { ...(o.summary as object), datasets: o.datasets } : o.summary } : {}),
        ...(o.artifact ? { artifact: o.artifact.data, artifactName: o.artifact.name, artifactType: o.artifact.type } : {}),
        ...(o.retryWait ? { nextAttemptAt: new Date(now.getTime() + wait * 1000), finishedAt: null } : { finishedAt: now }),
      })
      .where(eq(exportJobs.id, job.id));
    for (const l of ledger) {
      await tx
        .insert(exportLedger)
        .values({ targetId: job.targetId, pointKey: l.key, valueHash: l.hash, lastJobId: job.id, sentAt: now })
        .onConflictDoUpdate({ target: [exportLedger.targetId, exportLedger.pointKey], set: { valueHash: l.hash, lastJobId: job.id, sentAt: now } });
    }
    if (retracted.length) {
      await tx.delete(exportLedger).where(and(eq(exportLedger.targetId, job.targetId), inArray(exportLedger.pointKey, retracted)));
    }
    const [requester] = job.requestedBy ? await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, job.requestedBy)) : [];
    await recordAudit(tx, {
      actor: requester ?? null,
      countryId: job.countryId,
      projectId: job.projectId,
      action: o.retryWait ? "export.job.retry_scheduled" : "export.job.complete",
      entityType: "export_job",
      entityId: job.id,
      next: {
        targetId: job.targetId,
        mode: job.mode,
        outcome: o.status,
        attempt: job.attempts,
        payloadSha256: o.payloadSha256 ?? job.payloadSha256,
        rowCount: o.rowCount ?? null,
        error: o.error ?? null,
        ...(o.datasets ? { datasets: o.datasets.map((d) => ({ id: d.id, code: d.code, sha256: d.sha256 })) } : {}),
      },
    });
  });
}

async function executeJob(db: Db, job: ExportJobRow, deps: ExportDeps): Promise<void> {
  const [target] = await db.select().from(exportTargets).where(eq(exportTargets.id, job.targetId));
  if (!target) return finish(db, job, deps, { status: "failed", error: "Target no longer exists" });
  const scope = job.scope as { period: ReportPeriod; unitCodes: string[] | null; states: DatasetState[]; force?: boolean };
  const connector = getConnector(target.kind);
  const parsedConfig = parseTargetConfig(connector, target.config);
  if (!parsedConfig.ok) {
    return finish(db, job, deps, {
      status: "refused",
      error: `Invalid connector configuration: ${describeIssues(parsedConfig.issues)}`.slice(0, 500),
      summary: { preflight: preflightFromConfigIssues(parsedConfig.issues, deps.now()) },
    });
  }
  const config = parsedConfig.data;

  if (!target.enabled) return finish(db, job, deps, { status: "refused", error: "Target is disabled" });
  if (job.mode === "live" && !target.liveEnabled) return finish(db, job, deps, { status: "refused", error: "Live transmission is not enabled for this target" });

  // Re-evaluate eligibility at run time: the workflow may have changed since the job was queued (R-VW-4).
  const allowed = await effectiveStates(db, target, job.projectId);
  const states = scope.states.filter((s) => allowed.includes(s));
  if (states.length === 0) return finish(db, job, deps, { status: "refused", error: "No data state of this job is exportable any more" });
  // AUD-02, checked again: the target's period type may have changed since the job was queued.
  const targetPeriodType = connector.periodType(config);
  if (targetPeriodType && !periodMatchesType(scope.period, targetPeriodType)) {
    return finish(db, job, deps, { status: "refused", error: `The period ${scope.period.start} to ${scope.period.end} is not exactly one ${targetPeriodType} period, as the target expects` });
  }

  const mapRows = await db.select().from(exportMappings).where(eq(exportMappings.targetId, target.id));
  const mappings: MappingConfig[] = mapRows.map((m) => ({
    indicatorCode: m.indicatorCode,
    targetElement: m.targetElement,
    targetOptions: m.targetOptions as Record<string, string>,
    transform: m.transform as MappingConfig["transform"],
    enabled: m.enabled,
  }));
  const unitRows = await db.select().from(exportUnitMappings).where(eq(exportUnitMappings.targetId, target.id));
  const unitMap = new Map(unitRows.map((u) => [u.unitCode, u.targetUnit]));

  const rows = await getProviders().batches.getRows({
    projectId: job.projectId,
    period: scope.period,
    unitCodes: scope.unitCodes ?? undefined,
    indicatorCodes: mappings.filter((m) => m.enabled).map((m) => m.indicatorCode),
    states,
  });
  const { points, excluded } = buildPoints({
    rows,
    mappings,
    unitMap,
    period: scope.period,
    periodType: targetPeriodType,
    exportableStates: states,
    // Small cells never leave the platform (R-NF-15): same threshold as the dashboards.
    minCellSize: await minCellSizeOf(db, job.projectId),
  });
  const payload = connector.buildPayload(points, config);
  const payloadSha256 = sha256(stableStringify(payload));
  const datasets = (await compositionsForScope(db, { projectId: job.projectId, states, from: scope.period.start, to: scope.period.end })).map((d) => ({
    id: d.datasetId,
    code: d.code,
    state: d.state,
    sha256: d.sha256,
  }));
  const base = { payload, payloadSha256, rowCount: points.length, excludedCount: excluded.length, datasets };
  const excludedSummary = excluded.reduce<Record<string, number>>((acc, e) => ((acc[e.reason] = (acc[e.reason] ?? 0) + 1), acc), {});

  // Values sent earlier for this period that the platform no longer produces (audit DH-03): a lot reopened, a record
  // deleted or moved, a cell now suppressed. Only a full export of the period can tell (no unit filter).
  const retractions =
    connector.buildRetraction && !scope.unitCodes
      ? await staleLedgerPoints(db, target.id, job.projectId, formatPeriodId(scope.period, targetPeriodType), points, mappings)
      : [];
  const retractPayload = retractions.length && connector.buildRetraction ? connector.buildRetraction(retractions, config) : null;

  // MDH-06: offline preflight before anything leaves the platform; blocking checks refuse the live send.
  const preflight = preflightOffline({
    period: scope.period,
    periodType: targetPeriodType,
    trigger: target.trigger,
    schedule: target.schedule as ExportSchedule | null,
    liveEnabled: target.liveEnabled,
    projectScoped: target.projectId !== null,
    secretSet: Boolean(target.secretEncrypted),
    mappings,
    points,
    excluded,
    toRetract: retractPayload ? retractions.length : 0,
    ...(target.kind === "dhis2" ? { dhis2: config as Dhis2Config } : {}),
    now: deps.now(),
  });

  if (job.mode === "dry_run") {
    return finish(db, job, deps, {
      ...base,
      status: "dry_run",
      summary: { dryRun: true, points: points.length, excluded: excludedSummary, ...(retractPayload ? { toRetract: retractions.length } : {}), preflight },
    });
  }
  if (preflight.blocking > 0) {
    return finish(db, job, deps, { ...base, status: "refused", error: preflightRefusal(preflight), summary: { sent: 0, excluded: excludedSummary, ...(retractPayload ? { toRetract: retractions.length } : {}), preflight } });
  }

  // Send only what changed since the last successful transmission, unless a full re-send is requested (R-DH-4).
  const known = await db.select().from(exportLedger).where(eq(exportLedger.targetId, target.id));
  const hashes = new Map(known.map((k) => [k.pointKey, k.valueHash]));
  const toSend = scope.force ? points : points.filter((p) => hashes.get(p.pointKey) !== p.valueHash);
  const skipped = points.length - toSend.length;
  const sendCtx = { config, secret: target.secretEncrypted ? decryptSecret(target.secretEncrypted) : null, fetch: deps.fetch, dryRun: false };
  if (toSend.length === 0 && !retractPayload) {
    return finish(db, job, deps, { ...base, status: "succeeded", summary: { skippedUnchanged: skipped, excluded: excludedSummary, sent: 0, preflight } });
  }
  if (toSend.length === 0) {
    return finishRetraction(db, job, deps, base, { skippedUnchanged: skipped, excluded: excludedSummary, sent: 0, preflight }, [], retractions, retractPayload, connector, sendCtx);
  }
  const result = await connector.send(connector.buildPayload(toSend, config), sendCtx);
  const summary: Record<string, unknown> = { ...(result.summary as object | null), sent: toSend.length, skippedUnchanged: skipped, excluded: excludedSummary, preflight };
  if (!result.ok && result.retryable) {
    if (job.attempts < job.maxAttempts) return finish(db, job, deps, { ...base, status: "retry_wait", retryWait: true, error: result.error ?? "Temporary failure", summary });
    return finish(db, job, deps, { ...base, status: "failed", error: `${result.error ?? "Temporary failure"} (attempts exhausted)`, summary });
  }
  if (!result.ok) {
    const partial = (result.counts?.imported ?? 0) + (result.counts?.updated ?? 0) > 0;
    return finish(db, job, deps, { ...base, status: partial ? "partial" : "failed", error: result.error ?? "Transmission failed", summary, artifact: result.artifact });
  }
  // AUD-09: DHIS2 "ignores" a value identical to the stored one, but may also ignore a value it cannot store. Ignored
  // values are accepted as transmitted only when they are explained: the same value already in the ledger (forced
  // re-send), or a previous attempt of this send whose outcome is unknown (timeout, manual retry). Otherwise the job is
  // partial and nothing is recorded as transmitted: the next export sends the values again (harmless with
  // CREATE_AND_UPDATE).
  const ignored = result.counts?.ignored ?? 0;
  if (ignored > 0) {
    const previousAttempt = job.attempts > 1 || job.retryOf !== null;
    const identical = previousAttempt ? toSend.length : toSend.filter((p) => hashes.get(p.pointKey) === p.valueHash).length;
    const unexplained = Math.max(0, ignored - identical);
    summary.ignoredIdentical = ignored - unexplained;
    summary.ignoredUnexplained = unexplained;
    if (unexplained > 0) {
      return finish(db, job, deps, {
        ...base,
        status: "partial",
        error: `${unexplained} value(s) ignored by DHIS2 without a conflict and not known as already stored: check them in DHIS2 (nothing recorded as transmitted)`,
        summary,
        artifact: result.artifact,
      });
    }
  }
  const sentLedger = toSend.map((p) => ({ key: p.pointKey, hash: p.valueHash }));
  if (retractPayload) return finishRetraction(db, job, deps, { ...base, artifact: result.artifact }, summary, sentLedger, retractions, retractPayload, connector, sendCtx);
  await finish(db, job, deps, { ...base, status: "succeeded", summary, artifact: result.artifact }, sentLedger);
}

/** Second step of a live export: deletes the stale values from the target, then closes the job (audit DH-03). */
async function finishRetraction(
  db: Db,
  job: ExportJobRow,
  deps: ExportDeps,
  base: Omit<Outcome, "status">,
  summary: Record<string, unknown>,
  sentLedger: { key: string; hash: string }[],
  retractions: (ExportKey & { pointKey: string })[],
  payload: unknown,
  connector: ExportConnector<unknown>,
  ctx: SendContext<unknown>,
): Promise<void> {
  const result = connector.retract ? await connector.retract(payload, ctx) : { ok: false, retryable: false, summary: null, error: "Retraction not supported" };
  const full = { ...summary, retracted: { requested: retractions.length, result: result.summary } };
  if (!result.ok) {
    // What was sent is recorded; the stale values stay in the ledger and are retracted again by the next full export.
    const anySent = sentLedger.length > 0;
    return finish(db, job, deps, { ...base, status: anySent ? "partial" : "failed", error: `Removal of ${retractions.length} outdated value(s) failed: ${result.error ?? "unknown error"}`, summary: full }, sentLedger);
  }
  await finish(db, job, deps, { ...base, status: "succeeded", summary: full }, sentLedger, retractions.map((r) => r.pointKey));
}

/**
 * Ledger entries of this target and project for the period that the current export no longer contains, restricted to
 * the elements still mapped (a mapping removed on purpose does not delete history). Keys are `element|unit|period|options`.
 */
async function staleLedgerPoints(
  db: Db,
  targetId: string,
  projectId: string,
  periodId: string,
  points: ExportPoint[],
  mappings: MappingConfig[],
): Promise<(ExportKey & { pointKey: string })[]> {
  const current = new Set(points.map((p) => p.pointKey));
  const mapped = new Set(mappings.filter((m) => m.enabled).map((m) => targetKeyOf(m.targetElement, m.targetOptions)));
  const known = await db
    .select({ pointKey: exportLedger.pointKey })
    .from(exportLedger)
    .innerJoin(exportJobs, eq(exportJobs.id, exportLedger.lastJobId))
    .where(and(eq(exportLedger.targetId, targetId), eq(exportJobs.projectId, projectId)));
  const out: (ExportKey & { pointKey: string })[] = [];
  for (const { pointKey } of known) {
    if (current.has(pointKey)) continue;
    const [element, unit, period, ...rest] = pointKey.split("|");
    if (!element || !unit || period !== periodId) continue;
    let options: Record<string, string>;
    try {
      options = JSON.parse(rest.join("|")) as Record<string, string>;
    } catch {
      continue;
    }
    if (!mapped.has(targetKeyOf(element, options))) continue;
    out.push({ element, unit, period, options, pointKey });
  }
  return out.sort((a, b) => (a.pointKey < b.pointKey ? -1 : 1));
}

// ------------------------------------------------------------------ triggers

/** Creates the jobs of scheduled targets that are due; returns their ids. Idempotent per period thanks to the in-flight check. */
export async function enqueueDueScheduledExports(db: Db, deps: ExportDeps = defaultExportDeps): Promise<string[]> {
  const now = deps.now();
  const due = await db
    .select()
    .from(exportTargets)
    .where(and(eq(exportTargets.enabled, true), eq(exportTargets.trigger, "scheduled"), lte(exportTargets.nextRunAt, now)));
  const ids: string[] = [];
  for (const t of due) {
    const schedule = t.schedule as ExportSchedule | null;
    // Move the schedule first (compare-and-set) so concurrent workers do not enqueue twice.
    const next = schedule ? nextRunAfter(schedule, now) : null;
    const moved = await db
      .update(exportTargets)
      .set({ nextRunAt: next, lastScheduledAt: now })
      .where(and(eq(exportTargets.id, t.id), eq(exportTargets.nextRunAt, t.nextRunAt as Date)))
      .returning({ id: exportTargets.id });
    if (!moved.length || !schedule) continue;
    const projectIds = t.projectId ? [t.projectId] : (await db.select({ id: projects.id }).from(projects).where(and(eq(projects.countryId, t.countryId), eq(projects.status, "active")))).map((p) => p.id);
    for (const projectId of projectIds) {
      // Every complete period since the previous run, oldest first, so that a stopped worker leaves no gap (audit DH-04).
      for (const period of missedPeriods(schedule.periodType, t.lastScheduledAt ?? null, now)) {
        try {
          const system = await systemContext(db, t);
          const { job } = await createExportJob(db, system, { targetId: t.id, projectId, period, mode: t.liveEnabled ? "live" : "dry_run", force: false }, { trigger: "scheduled" });
          ids.push(job.id);
        } catch (err) {
          console.error(JSON.stringify({ level: "error", msg: "scheduled export not queued", targetId: t.id, projectId, period: period.label, err: (err as Error).message }));
        }
      }
    }
  }
  return ids;
}

/** Called when a batch is published (workflow) for targets whose trigger is on_publish. */
export async function enqueueOnPublishExports(db: Db, event: { projectId: string; period: ReportPeriod; actorId?: string | null }): Promise<string[]> {
  const [project] = await db.select().from(projects).where(eq(projects.id, event.projectId));
  if (!project) return [];
  const targets = await db
    .select()
    .from(exportTargets)
    .where(and(eq(exportTargets.countryId, project.countryId), eq(exportTargets.enabled, true), eq(exportTargets.trigger, "on_publish")));
  const ids: string[] = [];
  for (const t of targets) {
    if (t.projectId && t.projectId !== project.id) continue;
    const system = await systemContext(db, t, event.actorId);
    try {
      const { job } = await createExportJob(db, system, { targetId: t.id, projectId: project.id, period: event.period, mode: t.liveEnabled ? "live" : "dry_run", force: false }, { trigger: "on_publish" });
      ids.push(job.id);
    } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "on-publish export not queued", targetId: t.id, err: (err as Error).message }));
    }
  }
  return ids;
}

/** Context attributed to automatic triggers: the user who configured the target (or published). */
async function systemContext(db: Db, target: ExportTargetRow, actorId?: string | null): Promise<RequestContext> {
  const { loadSessionUser } = await import("@mdp/db");
  const id = actorId ?? target.createdBy;
  const user = id ? await loadSessionUser(db, id) : null;
  if (!user) throw new Error("No user to attribute the automatic export to");
  return { actor: user, requestId: `auto-${target.id}` };
}

export { DEFAULT_EXPORTABLE_STATES };
