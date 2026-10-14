import { createHash } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { isFrozenState, SOURCE_CHANGE_REASON, type DatasetState } from "@mdp/shared";
import { recordAudit, type AuditActor } from "./audit";
import type { Executor } from "./client";
import { enqueueDatasetNotification } from "./notifications";
import { projects, type ProjectRow } from "./schema";
import { datasets, datasetSnapshots, type DatasetRow } from "./schema-core";

/**
 * Freezing of validated and published batches (ADR-0019).
 *
 * - The composition of a batch is the set of its usable submissions (ADR-0010), computed by the SQL function
 *   dataset_composition() (migration 0075): sorted ids and the sha256 of the ids joined with "\n".
 * - Entering validated or published takes a snapshot (dataset_snapshots) and stores its sha256 on the batch.
 * - A change of a submission of a frozen batch (KoBo edit, deletion, restoration) is kept, and, in the same
 *   transaction, the batch whose composition no longer matches its snapshot goes back to under_review with a system
 *   actor, whatever the project's transition configuration (same rule as a post-validation correction, R-VW-5):
 *   `dataset.transition` + `dataset.reopened` audit events, `changed_after_validation_at` set, reviewers notified.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Submission ids listed in one audit event; the count is always given in full. */
const AUDIT_ID_LIMIT = 100;

/** PostgreSQL array literal of uuids, bound as one parameter (no parameter explosion for large lists). */
function uuidArrayLiteral(ids: readonly string[]): string {
  for (const id of ids) if (!UUID_RE.test(id)) throw new Error(`Invalid uuid: ${id}`);
  return `{${ids.join(",")}}`;
}

export interface Composition {
  /** Sorted in text order. */
  submissionIds: string[];
  count: number;
  sha256: string;
}

/** sha256 of a composition exactly as dataset_composition() computes it: lower-case ids sorted in text order, joined with "\n". */
export function compositionSha256(ids: readonly string[]): string {
  const sorted = ids.map((x) => x.toLowerCase()).sort();
  return createHash("sha256").update(sorted.join("\n"), "utf8").digest("hex");
}

export async function datasetComposition(db: Executor, datasetId: string): Promise<Composition> {
  const r = await db.execute<{ submission_ids: string[]; submission_count: number; sha256: string }>(
    sql`SELECT submission_ids::text[] AS submission_ids, submission_count, sha256 FROM dataset_composition(${datasetId}::uuid)`,
  );
  const row = r.rows[0];
  return { submissionIds: row?.submission_ids ?? [], count: Number(row?.submission_count ?? 0), sha256: row?.sha256 ?? compositionSha256([]) };
}

export interface SnapshotSummary {
  id: number;
  sha256: string;
  count: number;
  at: Date;
}

/**
 * Freezes the current composition of a batch entering `state` (validated or published). Caller holds the row lock and
 * runs inside the transaction of the state change. Audited as `dataset.snapshot`.
 */
export async function takeSnapshot(
  tx: Executor,
  dataset: Pick<DatasetRow, "id" | "countryId" | "projectId">,
  opts: { state: DatasetState; actor: AuditActor | null; trigger?: "transition" | "demo"; ip?: string | null; requestId?: string | null },
): Promise<SnapshotSummary> {
  const c = await datasetComposition(tx, dataset.id);
  const trigger = opts.trigger ?? "transition";
  const [row] = await tx
    .insert(datasetSnapshots)
    .values({
      datasetId: dataset.id,
      countryId: dataset.countryId,
      projectId: dataset.projectId,
      state: opts.state,
      submissionCount: c.count,
      submissionIds: c.submissionIds,
      sha256: c.sha256,
      trigger,
      createdBy: opts.actor?.id ?? null,
    })
    .returning({ id: datasetSnapshots.id, createdAt: datasetSnapshots.createdAt });
  const snap = row!;
  await tx
    .update(datasets)
    .set({ frozenAt: snap.createdAt, compositionSha256: c.sha256, changedAfterValidationAt: null })
    .where(eq(datasets.id, dataset.id));
  await recordAudit(tx, {
    actor: opts.actor,
    countryId: dataset.countryId,
    projectId: dataset.projectId,
    action: "dataset.snapshot",
    entityType: "dataset",
    entityId: dataset.id,
    next: { state: opts.state, snapshotId: snap.id, sha256: c.sha256, count: c.count, trigger },
    ip: opts.ip,
    requestId: opts.requestId,
  });
  return { id: snap.id, sha256: c.sha256, count: c.count, at: snap.createdAt };
}

export type SourceChangeKind = "kobo_revision" | "kobo_deletion" | "kobo_restoration";

export interface SourceChangeOutcome {
  datasetId: string;
  code: string;
  previousState: DatasetState;
  /** The batch was frozen and its composition changed: it went back to under_review. */
  reopened: boolean;
}

/**
 * To be called by any module that changes a submission (KoBo revision, deletion, restoration), inside its transaction,
 * right after the change. Every batch holding one of `submissionIds` is locked; a frozen batch whose composition no
 * longer matches its snapshot is reopened (see the module comment), any other batch gets a `dataset.source_changed`
 * event for its history. Returns what happened per batch. System action: no user actor.
 */
export async function noteSourceChange(
  tx: Executor,
  input: { submissionIds: readonly string[]; kind: SourceChangeKind },
): Promise<SourceChangeOutcome[]> {
  const ids = [...new Set(input.submissionIds.map((x) => x.toLowerCase()))];
  if (!ids.length) return [];
  const links = await tx.execute<{ dataset_id: string; submission_id: string }>(
    sql`SELECT dataset_id::text AS dataset_id, submission_id::text AS submission_id FROM dataset_submissions
        WHERE submission_id = ANY(${uuidArrayLiteral(ids)}::uuid[])`,
  );
  const touched = new Map<string, string[]>();
  for (const l of links.rows) touched.set(l.dataset_id, [...(touched.get(l.dataset_id) ?? []), l.submission_id]);
  if (!touched.size) return [];

  // Fixed lock order (by id) so that two concurrent changes touching the same batches cannot deadlock.
  const locked = await tx.select().from(datasets).where(inArray(datasets.id, [...touched.keys()])).orderBy(asc(datasets.id)).for("update");
  const projectRows = await tx.select().from(projects).where(inArray(projects.id, [...new Set(locked.map((d) => d.projectId))]));
  const projectOf = new Map(projectRows.map((p) => [p.id, p]));
  const out: SourceChangeOutcome[] = [];
  for (const d of locked) {
    const subIds = (touched.get(d.id) ?? []).sort();
    const listed = { submissionIds: subIds.slice(0, AUDIT_ID_LIMIT), touchedCount: subIds.length, kind: input.kind };
    if (!isFrozenState(d.state)) {
      await recordAudit(tx, {
        actor: null,
        countryId: d.countryId,
        projectId: d.projectId,
        action: "dataset.source_changed",
        entityType: "dataset",
        entityId: d.id,
        next: { state: d.state, ...listed },
      });
      out.push({ datasetId: d.id, code: d.code, previousState: d.state, reopened: false });
      continue;
    }
    const c = await datasetComposition(tx, d.id);
    if (c.sha256 === d.compositionSha256) {
      out.push({ datasetId: d.id, code: d.code, previousState: d.state, reopened: false });
      continue;
    }
    await reopenForSourceChange(tx, d, projectOf.get(d.projectId) as ProjectRow, c, listed);
    out.push({ datasetId: d.id, code: d.code, previousState: d.state, reopened: true });
  }
  return out;
}

async function reopenForSourceChange(
  tx: Executor,
  d: DatasetRow,
  project: ProjectRow,
  c: Composition,
  listed: { submissionIds: string[]; touchedCount: number; kind: SourceChangeKind },
): Promise<void> {
  const now = new Date();
  const [updated] = await tx
    .update(datasets)
    .set({
      state: "under_review",
      version: d.version + 1,
      stateChangedAt: now,
      updatedAt: now,
      note: SOURCE_CHANGE_REASON,
      lastAction: "reopened",
      lastActionAt: now,
      lastActionBy: null,
      frozenAt: null,
      changedAfterValidationAt: now,
    })
    .where(eq(datasets.id, d.id))
    .returning();
  // Every state change writes dataset.transition (the History tab and the publication delay read it).
  await recordAudit(tx, {
    actor: null,
    countryId: d.countryId,
    projectId: d.projectId,
    action: "dataset.transition",
    entityType: "dataset",
    entityId: d.id,
    previous: { state: d.state, version: d.version },
    next: { state: "under_review", version: updated!.version, reason: SOURCE_CHANGE_REASON, trigger: "source_change", kind: listed.kind },
  });
  await recordAudit(tx, {
    actor: null,
    countryId: d.countryId,
    projectId: d.projectId,
    action: "dataset.reopened",
    entityType: "dataset",
    entityId: d.id,
    previous: { state: d.state, sha256: d.compositionSha256, frozenAt: d.frozenAt },
    next: { state: "under_review", sha256: c.sha256, count: c.count, reason: SOURCE_CHANGE_REASON, trigger: "source_change", ...listed },
  });
  await enqueueDatasetNotification(tx, { event: "dataset_changed_after_validation", dataset: updated!, project, actor: null, reason: null });
}

// ------------------------------------------------------------------------------------------------ reading

/** Traceability record of one batch used by a report or an export (ADR-0019). */
export interface CompositionRef {
  datasetId: string;
  code: string;
  state: DatasetState;
  count: number;
  /** sha256 of the composition at the time of use. */
  sha256: string;
  /** sha256 of the last snapshot, null when the batch was never frozen. */
  snapshotSha256: string | null;
  frozenAt: string | null;
}

/** Composition of each batch, ordered by code. */
export async function compositionsOf(db: Executor, datasetIds: readonly string[]): Promise<CompositionRef[]> {
  const ids = [...new Set(datasetIds)];
  if (!ids.length) return [];
  const rows = await db.select().from(datasets).where(inArray(datasets.id, ids)).orderBy(asc(datasets.code), asc(datasets.id));
  const out: CompositionRef[] = [];
  for (const d of rows) {
    const c = await datasetComposition(db, d.id);
    out.push({
      datasetId: d.id,
      code: d.code,
      state: d.state,
      count: c.count,
      sha256: c.sha256,
      snapshotSha256: d.compositionSha256,
      frozenAt: d.frozenAt ? d.frozenAt.toISOString() : null,
    });
  }
  return out;
}

/**
 * Batches whose usable records feed the figures of a project for a period and set of states: the batches of the rows of
 * analytics_observations (the source of the aggregates) observed in [from, to].
 */
export async function compositionsForScope(
  db: Executor,
  q: { projectId: string; states: readonly DatasetState[]; from: string; to: string },
): Promise<CompositionRef[]> {
  if (!q.states.length) return [];
  const states = `{${q.states.map((s) => s.replace(/[^a-z_]/g, "")).join(",")}}`;
  const r = await db.execute<{ dataset_id: string }>(sql`SELECT DISTINCT o.dataset_id::text AS dataset_id FROM analytics_observations o
    WHERE o.project_id = ${q.projectId}::uuid AND o.dataset_id IS NOT NULL AND o.state = ANY(${states}::text[])
      AND o.observed_on BETWEEN ${q.from}::date AND ${q.to}::date`);
  return compositionsOf(db, r.rows.map((x) => x.dataset_id));
}
