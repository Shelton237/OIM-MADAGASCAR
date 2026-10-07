import { and, eq, inArray } from "drizzle-orm";
import {
  isExportableState,
  resolveWorkflowConfig,
  workflowConfigSchema,
  type DatasetState,
  type WorkflowConfig,
  type WorkflowConfigInput,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { requireProject } from "./projects";
import { datasets, datasetSubmissions, workflowConfigs } from "./schema-core";

/** Effective configuration of a project: stored row over the SRS 6.2 defaults. */
export async function loadWorkflowConfig(db: Executor, projectId: string): Promise<WorkflowConfig> {
  const [row] = await db.select().from(workflowConfigs).where(eq(workflowConfigs.projectId, projectId));
  if (!row) return resolveWorkflowConfig();
  return resolveWorkflowConfig({
    transitions: row.transitions,
    exportableStates: row.exportableStates,
    blockOnOpenThreads: row.blockOnOpenThreads,
  });
}

export async function getWorkflowConfig(db: Executor, ctx: RequestContext, projectId: string) {
  await requireProject(db, ctx.actor, projectId, "data:read");
  const [row] = await db.select({ p: workflowConfigs.projectId }).from(workflowConfigs).where(eq(workflowConfigs.projectId, projectId));
  return { projectId, isDefault: !row, ...(await loadWorkflowConfig(db, projectId)) };
}

/** Replaces the project's configuration (R-VW-3, R-VW-4). Audited with previous and new values. */
export async function updateWorkflowConfig(db: Db, ctx: RequestContext, projectId: string, input: WorkflowConfigInput) {
  const project = await requireProject(db, ctx.actor, projectId, "workflow:configure");
  const parsed = workflowConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ServiceError("validation_failed", "Invalid workflow configuration", parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
  }
  const next = resolveWorkflowConfig(parsed.data);
  return db.transaction(async (tx) => {
    const previous = await loadWorkflowConfig(tx, projectId);
    await tx
      .insert(workflowConfigs)
      .values({
        projectId,
        countryId: project.countryId,
        transitions: next.transitions,
        exportableStates: next.exportableStates,
        blockOnOpenThreads: next.blockOnOpenThreads,
        updatedBy: ctx.actor.id,
      })
      .onConflictDoUpdate({
        target: workflowConfigs.projectId,
        set: {
          transitions: next.transitions,
          exportableStates: next.exportableStates,
          blockOnOpenThreads: next.blockOnOpenThreads,
          updatedBy: ctx.actor.id,
          updatedAt: new Date(),
        },
      });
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
