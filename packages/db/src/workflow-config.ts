import { and, eq, inArray } from "drizzle-orm";
import {
  analysisBlockedStates,
  isExportableState,
  resolveWorkflowConfig,
  workflowConfigSchema,
  type DatasetState,
  type WorkflowConfig,
  type WorkflowConfigInput,
  type WorkflowLevels,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { requireProject } from "./projects";
import { datasets, datasetSubmissions, workflowConfigs, type WorkflowConfigRow } from "./schema-core";

function fromRow(row: WorkflowConfigRow): WorkflowConfig {
  return resolveWorkflowConfig({
    levels: row.levels as WorkflowLevels,
    transitions: row.transitions,
    exportableStates: row.exportableStates,
    blockOnOpenThreads: row.blockOnOpenThreads,
    fourEyes: row.fourEyes,
    regional: { mode: row.regionalMode },
    reports: { requireValidated: row.reportsRequireValidated },
  });
}

/**
 * Effective configuration of a project: stored row over the defaults of its number of levels. A project without a row
 * follows the three-level defaults (ADR-0025); migration 0082 gave every project that existed before a two-level row.
 */
export async function loadWorkflowConfig(db: Executor, projectId: string): Promise<WorkflowConfig> {
  const [row] = await db.select().from(workflowConfigs).where(eq(workflowConfigs.projectId, projectId));
  if (!row) return resolveWorkflowConfig();
  return fromRow(row);
}

export async function getWorkflowConfig(db: Executor, ctx: RequestContext, projectId: string) {
  await requireProject(db, ctx.actor, projectId, "data:read");
  const [row] = await db.select({ p: workflowConfigs.projectId }).from(workflowConfigs).where(eq(workflowConfigs.projectId, projectId));
  return { projectId, isDefault: !row, ...(await loadWorkflowConfig(db, projectId)) };
}

/**
 * Replaces the project's configuration (R-VW-3, R-VW-4, ADR-0025). Audited with previous and new values. Omitted
 * `transitions` take the defaults of `levels`; changing the number of levels never moves a batch: a batch already in
 * `regional_review` keeps its state and the transitions configured out of it.
 */
export async function updateWorkflowConfig(db: Db, ctx: RequestContext, projectId: string, input: WorkflowConfigInput) {
  const project = await requireProject(db, ctx.actor, projectId, "workflow:configure");
  const parsed = workflowConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ServiceError("validation_failed", "Invalid workflow configuration", parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
  }
  const next = resolveWorkflowConfig(parsed.data);
  const values = {
    transitions: next.transitions,
    exportableStates: next.exportableStates,
    blockOnOpenThreads: next.blockOnOpenThreads,
    levels: next.levels,
    fourEyes: next.fourEyes,
    regionalMode: next.regional.mode,
    reportsRequireValidated: next.reports.requireValidated,
    updatedBy: ctx.actor.id,
  };
  return db.transaction(async (tx) => {
    const previous = await loadWorkflowConfig(tx, projectId);
    await tx
      .insert(workflowConfigs)
      .values({ projectId, countryId: project.countryId, ...values })
      .onConflictDoUpdate({ target: workflowConfigs.projectId, set: { ...values, updatedAt: new Date() } });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId,
      action: "workflow.config_update",
      entityType: "workflow_config",
      entityId: projectId,
      previous,
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { projectId, isDefault: false, ...next };
  });
}

/** States whose data may leave the platform for this project (R-VW-4). Reusable by the export layer. */
export async function getExportableStates(db: Executor, projectId: string): Promise<DatasetState[]> {
  return (await loadWorkflowConfig(db, projectId)).exportableStates;
}

export async function isDatasetExportable(db: Executor, datasetId: string): Promise<boolean> {
  const [d] = await db.select({ state: datasets.state, projectId: datasets.projectId }).from(datasets).where(eq(datasets.id, datasetId));
  if (!d) return false;
  return isExportableState(d.state, await loadWorkflowConfig(db, d.projectId));
}

/**
 * Analysis after validation (ADR-0025): refuses a report generation or an AI draft that would draw on data not yet
 * validated, when the project requires it (`reports.requireValidated`, default). Error `409 conflict` with
 * `details.reason = "validation_required"` and the refused states. Call it before queuing a run or sending a payload.
 */
export async function assertAnalysisAllowed(db: Executor, projectId: string, states: readonly DatasetState[]): Promise<void> {
  const config = await loadWorkflowConfig(db, projectId);
  const blocked = analysisBlockedStates(states, config);
  if (blocked.length) {
    throw new ServiceError("conflict", "Reports and AI drafts need validated data on this project", { reason: "validation_required", states: blocked });
  }
}

/** Ids of the datasets of a project that are in an exportable state. */
export async function listExportableDatasetIds(db: Executor, projectId: string): Promise<string[]> {
  const states = await getExportableStates(db, projectId);
  if (!states.length) return [];
  const rows = await db
    .select({ id: datasets.id })
    .from(datasets)
    .where(and(eq(datasets.projectId, projectId), inArray(datasets.state, states)));
  return rows.map((r) => r.id);
}

/**
 * Submission ids that may be exported for a project: those linked to a dataset in an exportable state.
 * Submissions without a dataset, or in other states, must not be transmitted (R-VW-4).
 */
export async function listExportableSubmissionIds(db: Executor, projectId: string): Promise<string[]> {
  const states = await getExportableStates(db, projectId);
  if (!states.length) return [];
  const rows = await db
    .select({ id: datasetSubmissions.submissionId })
    .from(datasetSubmissions)
    .innerJoin(datasets, eq(datasets.id, datasetSubmissions.datasetId))
    .where(and(eq(datasets.projectId, projectId), inArray(datasets.state, states)));
  return rows.map((r) => r.id);
}
