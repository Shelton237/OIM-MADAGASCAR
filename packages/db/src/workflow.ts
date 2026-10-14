import { and, eq } from "drizzle-orm";
import {
  isFrozenState,
  planTransition,
  type CorrectionInput,
  type DatasetState,
  type NotificationEvent,
  type TransitionInput,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { buildDetail, datasetTrust, loadDatasetAccess, openThreadCount, toDatasetViews, type DatasetAccess, type DatasetDetail } from "./datasets";
import { ServiceError } from "./errors";
import { enqueueDatasetNotification } from "./notifications";
import { takeSnapshot } from "./snapshots";
import { datasets, datasetSubmissions, type DatasetRow } from "./schema-core";
import { loadWorkflowConfig } from "./workflow-config";

/**
 * Dataset state machine (R-VW-3): transitions and required roles come from the project configuration
 * (defaults: SRS 6.2). Every change is audited in the same transaction, bumps `version` and queues the
 * notifications of R-VW-6. Post-validation corrections go through applyCorrectionRule (R-VW-5). Entering validated or
 * published freezes the composition of the batch (snapshot, ADR-0019); leaving those states unfreezes it.
 */

const NOTIFY_ON_ENTER: Partial<Record<DatasetState, NotificationEvent>> = {
  under_review: "dataset_awaiting_review",
  validated: "dataset_validated",
  rejected: "dataset_rejected",
};

interface StateChange {
  to: DatasetState;
  reason: string | null;
  trigger: "transition" | "post_validation_correction";
  extra?: Record<string, unknown>;
}

/** Persists a state change, its audit event and notification. Caller holds the row lock. */
async function commitStateChange(tx: Executor, ctx: RequestContext, access: DatasetAccess, change: StateChange): Promise<DatasetRow> {
  const { dataset, project } = access;
  const now = new Date();
  const [updated] = await tx
    .update(datasets)
    .set({
      state: change.to,
      version: dataset.version + 1,
      stateChangedAt: now,
      updatedAt: now,
      note: change.reason,
      lastAction: `state:${change.to}`,
      lastActionAt: now,
      lastActionBy: ctx.actor.id,
      // A batch out of validated / published is no longer frozen; its last snapshot sha256 stays for reference.
      ...(isFrozenState(change.to) ? {} : { frozenAt: null }),
      ...(change.trigger === "post_validation_correction" ? { changedAfterValidationAt: now } : {}),
    })
    .where(and(eq(datasets.id, dataset.id), eq(datasets.version, dataset.version)))
    .returning();
  if (!updated) throw new ServiceError("conflict", "The dataset was modified by another user, refresh and retry", { reason: "version_mismatch" });

  await recordAudit(tx, {
    actor: auditActor(ctx.actor),
    countryId: project.countryId,
    projectId: project.id,
    action: "dataset.transition",
    entityType: "dataset",
    entityId: dataset.id,
    previous: { state: dataset.state, version: dataset.version },
    next: { state: change.to, version: updated.version, reason: change.reason, trigger: change.trigger, ...change.extra },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });

  let current: DatasetRow = updated;
  if (isFrozenState(change.to)) {
    const snap = await takeSnapshot(tx, updated, { state: change.to, actor: auditActor(ctx.actor), ip: ctx.ip, requestId: ctx.requestId });
    current = { ...updated, frozenAt: snap.at, compositionSha256: snap.sha256, changedAfterValidationAt: null };
  }

  const event = NOTIFY_ON_ENTER[change.to];
  if (event) {
    await enqueueDatasetNotification(tx, {
      event,
      dataset: current,
      project,
      actor: { id: ctx.actor.id, name: ctx.actor.name },
      reason: change.reason,
    });
  }
  return current;
}

/** Moves a dataset along a configured transition. Errors: not_found, forbidden, invalid_transition, validation_failed, conflict. */
export async function transitionDataset(db: Db, ctx: RequestContext, datasetId: string, input: TransitionInput): Promise<DatasetDetail> {
  return db.transaction(async (tx) => {
    const access = await loadDatasetAccess(tx, ctx.actor, datasetId, { action: "dataset:transition", lock: true });
    const { dataset, project, roles } = access;
    if (input.expectedVersion !== undefined && input.expectedVersion !== dataset.version) {
      throw new ServiceError("conflict", "The dataset was modified by another user, refresh and retry", {
        reason: "version_mismatch",
        currentVersion: dataset.version,
      });
    }
    const config = await loadWorkflowConfig(tx, project.id);
    const plan = planTransition(config, dataset.state, input.to, roles, input.reason);
    if (!plan.ok) {
      if (plan.code === "reason_required") throw new ServiceError("validation_failed", plan.message, [{ path: ["reason"], message: plan.message }]);
      throw new ServiceError(plan.code, plan.message, { from: dataset.state, to: input.to });
    }
    if (config.blockOnOpenThreads && input.to === "validated") {
      const open = await openThreadCount(tx, dataset.id);
      if (open > 0) throw new ServiceError("conflict", "Unresolved comment threads block validation", { reason: "unresolved_threads", count: open });
    }
    const updated = await commitStateChange(tx, ctx, access, { to: input.to, reason: input.reason?.trim() || null, trigger: "transition" });
    const [view] = await toDatasetViews(tx, [updated], new Map([[project.id, project.name]]));
    return buildDetail(view!, { ...access, dataset: updated }, config, await openThreadCount(tx, dataset.id), await datasetTrust(tx, updated));
  });
}

export interface CorrectionResult {
  /** The dataset moved back to under_review because it was validated or published (R-VW-5). */
  reopened: boolean;
  datasetId: string;
  state: DatasetState;
}

/**
 * R-VW-5. Records that a record of a dataset was corrected. The correction is always audited
 * (`dataset.record_corrected`, with previous and new values). If the dataset is Validated or Published it
 * returns to Under review in the same transaction, whatever the project's transition configuration, and
 * reviewers are notified. Nothing is edited silently.
 *
 * Meant to be called by any module that edits a record, inside its own transaction, right next to the edit:
 *   await applyCorrectionRule(tx, ctx, { datasetId, submissionId, field, previousValue, newValue, reason })
 * `datasetId` may be omitted: it is then looked up from the submission link (returns null when unlinked).
 */
export async function applyCorrectionRule(
  tx: Executor,
  ctx: RequestContext,
  input: CorrectionInput & { datasetId?: string },
): Promise<CorrectionResult | null> {
  let datasetId = input.datasetId;
  if (!datasetId) {
    const [link] = await tx.select({ datasetId: datasetSubmissions.datasetId }).from(datasetSubmissions).where(eq(datasetSubmissions.submissionId, input.submissionId));
    if (!link) return null;
    datasetId = link.datasetId;
  }
  const access = await loadDatasetAccess(tx, ctx.actor, datasetId, { action: "data:edit", lock: true });
  const [link] = await tx
    .select({ id: datasetSubmissions.submissionId })
    .from(datasetSubmissions)
    .where(and(eq(datasetSubmissions.datasetId, datasetId), eq(datasetSubmissions.submissionId, input.submissionId)));
  if (!link) throw new ServiceError("validation_failed", "The record does not belong to this dataset", [{ path: ["submissionId"], message: "not in dataset" }]);

  const { dataset, project } = access;
  const reopen = dataset.state === "validated" || dataset.state === "published";
  await recordAudit(tx, {
    actor: auditActor(ctx.actor),
    countryId: project.countryId,
    projectId: project.id,
    action: "dataset.record_corrected",
    entityType: "dataset",
    entityId: dataset.id,
    previous: { state: dataset.state, submissionId: input.submissionId, field: input.field ?? null, value: input.previousValue ?? null },
    next: { state: reopen ? "under_review" : dataset.state, submissionId: input.submissionId, field: input.field ?? null, value: input.newValue ?? null, reason: input.reason },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  if (!reopen) return { reopened: false, datasetId: dataset.id, state: dataset.state };

  const updated = await commitStateChange(tx, ctx, access, {
    to: "under_review",
    reason: input.reason,
    trigger: "post_validation_correction",
    extra: { submissionId: input.submissionId, field: input.field ?? null },
  });
  return { reopened: true, datasetId: dataset.id, state: updated.state };
}

/** HTTP-facing wrapper of applyCorrectionRule with its own transaction. */
export async function recordCorrection(db: Db, ctx: RequestContext, datasetId: string, input: CorrectionInput): Promise<CorrectionResult> {
  const result = await db.transaction((tx) => applyCorrectionRule(tx, ctx, { ...input, datasetId }));
  return result as CorrectionResult;
}
