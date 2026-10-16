import { eq, sql } from "drizzle-orm";
import { pgArray } from "./text";
import { auditActor, forms, recordAudit, ServiceError, type Db, type Executor, type FormRow, type RequestContext } from "@mdp/db";
import { isOfflineAssetUid, normalisationConfigSchema } from "@mdp/shared";
import type { FormSource, NormalisationConfig } from "@mdp/shared";

/** Administration services: forms, versions, mapping, ingestion journal. Authorisation is decided by the route. */

export interface FormView {
  id: string;
  assetUid: string;
  name: string;
  koboStatus: string;
  projectId: string | null;
  attachmentsPolicy: string;
  normalisation: NormalisationConfig;
  currentVersionId: string | null;
  submissionCount: number;
  lastSubmissionAt: Date | null;
  lastCatchupAt: Date | null;
  consecutiveFailures: number;
  lastError: string | null;
  /** `kobo`: discovered through the API; `xlsform`: imported from a file (ADR-0023). */
  source: FormSource;
  /** Imported from an XLSForm and not yet attached to a KoBo asset: no webhook, no catch-up, schema from the file. */
  offline: boolean;
  xlsformIdString: string | null;
  attachedAt: Date | null;
  versions: {
    id: string; number: number; koboVersionId: string; status: string; fieldCount: number; changes: unknown;
    deployedAt: Date | null; createdAt: Date; submissionCount: number; dataKept: boolean;
  }[];
}

async function toView(db: Executor, f: FormRow): Promise<FormView> {
  const versions = await db.execute<{
    id: string; version_number: number; kobo_version_id: string; status: string; field_count: number; changes: unknown;
    deployed_at: Date | null; created_at: Date; n: string;
  }>(sql`SELECT v.id, v.version_number, v.kobo_version_id, v.status, v.field_count, v.changes, v.deployed_at, v.created_at,
            (SELECT count(*) FROM submissions s WHERE s.form_version_id = v.id AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL) AS n
         FROM form_versions v WHERE v.form_id = ${f.id} ORDER BY v.version_number DESC`);
  const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM submissions WHERE form_id = ${f.id} AND superseded_by IS NULL AND kobo_deleted_at IS NULL`);
  return {
    id: f.id, assetUid: f.assetUid, name: f.name, koboStatus: f.koboStatus, projectId: f.projectId, attachmentsPolicy: f.attachmentsPolicy,
    normalisation: normalisationConfigSchema.parse(f.normalisation ?? {}), currentVersionId: f.currentVersionId,
    submissionCount: Number(total.rows[0]?.n ?? 0), lastSubmissionAt: f.lastSubmissionAt, lastCatchupAt: f.lastCatchupAt,
    consecutiveFailures: f.consecutiveFailures, lastError: f.lastError,
    source: (f.source === "xlsform" ? "xlsform" : "kobo") as FormSource,
    offline: f.source === "xlsform" && f.attachedAt === null && isOfflineAssetUid(f.assetUid),
    xlsformIdString: f.xlsformIdString, attachedAt: f.attachedAt,
    versions: versions.rows.map((v) => ({
      id: v.id, number: v.version_number, koboVersionId: v.kobo_version_id, status: v.status, fieldCount: v.field_count, changes: v.changes,
      deployedAt: v.deployed_at, createdAt: v.created_at, submissionCount: Number(v.n),
      // Archived versions stay listed with their data (R-KB-4, design 06 "données conservées").
      dataKept: true,
    })),
  };
}

export async function listForms(
  db: Executor,
  countryId: string,
  f: { projectId?: string; mapped?: boolean; q?: string; restrictToProjects?: string[] | "all" },
): Promise<FormView[]> {
  const conds = [sql`country_id = ${countryId}`];
  if (f.projectId) conds.push(sql`project_id = ${f.projectId}`);
  if (f.mapped === true) conds.push(sql`project_id IS NOT NULL`);
  if (f.mapped === false) conds.push(sql`project_id IS NULL`);
  if (f.q) conds.push(sql`(name ILIKE ${`%${f.q}%`} OR asset_uid ILIKE ${`%${f.q}%`})`);
  if (f.restrictToProjects && f.restrictToProjects !== "all") conds.push(f.restrictToProjects.length ? sql`project_id = ANY(${pgArray(f.restrictToProjects)}::uuid[])` : sql`false`);
  const rows = await db.execute<Record<string, unknown>>(sql`SELECT id FROM forms WHERE ${sql.join(conds, sql` AND `)} ORDER BY name`);
  const out: FormView[] = [];
  for (const r of rows.rows) {
    const form = await getFormRow(db, countryId, r.id as string);
    if (form) out.push(await toView(db, form));
  }
  return out;
}

export async function getFormRow(db: Executor, countryId: string, id: string): Promise<FormRow | null> {
  const [row] = await db.select().from(forms).where(eq(forms.id, id));
  return row && row.countryId === countryId ? row : null;
}

export async function getForm(db: Executor, countryId: string, id: string): Promise<FormView | null> {
  const row = await getFormRow(db, countryId, id);
  return row ? toView(db, row) : null;
}

export async function listVersionFields(db: Executor, countryId: string, formId: string, versionId: string) {
  const form = await getFormRow(db, countryId, formId);
  if (!form) throw new ServiceError("not_found", "Form not found");
  const f = await db.execute(sql`SELECT f.path, f.name, f.kind, f.type, f.data_type AS "dataType", f.label, f.required, f.choice_list AS "choiceList",
      f.parent_path AS "parentPath", f.repeat_path AS "repeatPath", f.position
    FROM form_fields f JOIN form_versions v ON v.id = f.form_version_id WHERE v.form_id = ${formId} AND v.id = ${versionId} ORDER BY f.position`);
  const c = await db.execute(sql`SELECT c.list_name AS "listName", c.name, c.label FROM form_choices c JOIN form_versions v ON v.id = c.form_version_id
    WHERE v.form_id = ${formId} AND v.id = ${versionId} ORDER BY c.list_name, c.position`);
  return { fields: f.rows, choices: c.rows };
}

/**
 * Merged view of the fields across all versions of a form, keyed by path: the stable shape dashboards read, unaffected by
 * versions that added, removed or retyped a question (R-KB-4).
 */
export async function fieldCatalog(db: Executor, countryId: string, formId: string) {
  if (!(await getFormRow(db, countryId, formId))) throw new ServiceError("not_found", "Form not found");
  const r = await db.execute<{ path: string; data_types: string[]; versions: number[]; label: unknown; current: boolean }>(sql`
    SELECT f.path, array_agg(DISTINCT f.data_type) AS data_types, array_agg(DISTINCT v.version_number ORDER BY v.version_number) AS versions,
           (array_agg(f.label ORDER BY v.version_number DESC))[1] AS label, bool_or(v.status = 'active') AS current
    FROM form_fields f JOIN form_versions v ON v.id = f.form_version_id WHERE v.form_id = ${formId}
    GROUP BY f.path ORDER BY min(f.position)`);
  return r.rows.map((x) => ({ path: x.path, dataTypes: x.data_types, typeConflict: x.data_types.length > 1, versions: x.versions, label: x.label, inCurrentVersion: x.current }));
}

export async function updateForm(
  db: Db,
  ctx: RequestContext,
  id: string,
  patch: { projectId?: string | null; attachmentsPolicy?: string; normalisation?: NormalisationConfig },
  authorizeProject: (projectId: string | null) => void | Promise<void>,
): Promise<FormView> {
  const countryId = ctx.actor.countryId;
  await db.transaction(async (tx) => {
    const before = await getFormRow(tx, countryId, id);
    if (!before) throw new ServiceError("not_found", "Form not found");
    if (patch.projectId !== undefined) {
      await authorizeProject(before.projectId);
      await authorizeProject(patch.projectId);
      if (patch.projectId) {
        const p = await tx.execute(sql`SELECT 1 FROM projects WHERE id = ${patch.projectId} AND country_id = ${countryId}`);
        if (!p.rows.length) throw new ServiceError("validation_failed", "Project not found");
      }
    } else {
      await authorizeProject(before.projectId);
    }
    const next = {
      projectId: patch.projectId === undefined ? before.projectId : patch.projectId,
      attachmentsPolicy: patch.attachmentsPolicy ?? before.attachmentsPolicy,
      normalisation: patch.normalisation ?? before.normalisation,
    };
    await tx.execute(sql`UPDATE forms SET project_id = ${next.projectId}, attachments_policy = ${next.attachmentsPolicy},
      normalisation = ${JSON.stringify(next.normalisation)}::jsonb, updated_at = now() WHERE id = ${id}`);
    if (next.projectId !== before.projectId) {
      // Data received before the mapping follows it; nothing is lost when a form is mapped late.
      await tx.execute(sql`UPDATE submissions SET project_id = ${next.projectId} WHERE form_id = ${id}`);
      if (next.projectId) {
        await tx.execute(sql`UPDATE location_quarantine SET project_ids = ARRAY(SELECT DISTINCT unnest(project_ids || ${pgArray([next.projectId])}::uuid[]))
          WHERE ${id}::uuid = ANY(form_ids)`);
      }
    }
    await recordAudit(tx, {
      actor: auditActor(ctx.actor), countryId, projectId: next.projectId ?? before.projectId,
      action: patch.projectId !== undefined && patch.projectId !== before.projectId ? "form.map" : "form.update",
      entityType: "form", entityId: id, ip: ctx.ip, requestId: ctx.requestId,
      previous: { projectId: before.projectId, attachmentsPolicy: before.attachmentsPolicy, normalisation: before.normalisation },
      next,
    });
  });
  return (await getForm(db, countryId, id))!;
}

export interface RunsFilter {
  formId?: string;
  projectId?: string;
  result?: string;
  source?: string;
  failuresOnly?: boolean;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
  restrictToProjects?: string[] | "all";
}

/** Ingestion journal (R-KB-6): date, form, result, error, retry count. */
export async function listRuns(db: Executor, countryId: string, f: RunsFilter) {
  const conds = [sql`l.country_id = ${countryId}`];
  if (f.formId) conds.push(sql`l.form_id = ${f.formId}`);
  if (f.projectId) conds.push(sql`fm.project_id = ${f.projectId}`);
  if (f.result) conds.push(sql`l.result = ${f.result}`);
  if (f.source) conds.push(sql`l.source = ${f.source}`);
  if (f.failuresOnly) conds.push(sql`l.result = 'failure'`);
  if (f.from) conds.push(sql`l.created_at >= ${f.from}`);
  if (f.to) conds.push(sql`l.created_at <= ${f.to}`);
  if (f.restrictToProjects && f.restrictToProjects !== "all") conds.push(f.restrictToProjects.length ? sql`fm.project_id = ANY(${pgArray(f.restrictToProjects)}::uuid[])` : sql`false`);
  const where = sql.join(conds, sql` AND `);
  const rows = await db.execute(sql`SELECT l.id, l.created_at AS "at", l.form_id AS "formId", fm.name AS "form", l.kobo_uuid AS "koboUuid", l.source, l.result,
      l.error, l.error_code AS "errorCode", l.retry_count AS "retryCount", l.details
    FROM ingestion_logs l LEFT JOIN forms fm ON fm.id = l.form_id WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`);
  const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ingestion_logs l LEFT JOIN forms fm ON fm.id = l.form_id WHERE ${where}`);
  return { items: rows.rows, total: Number(total.rows[0]?.n ?? 0) };
}
