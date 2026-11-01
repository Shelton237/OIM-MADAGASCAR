import { sql } from "drizzle-orm";
import { retentionDefaults, type EraseSubmissionInput, type RetentionPolicy, type RetentionPolicyInput, type SubmissionRef } from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";

/**
 * Retention and minimisation of personal data (R-NF-14, R-NF-15, law 2014-038; ADR-0022, migration 0078).
 *
 * - Raw payloads of superseded revisions and of submissions deleted in KoBo are erased after a delay (default 180 d).
 * - Every raw payload older than N months is minimised: only KoBo identifiers and the questions read by the project's
 *   indicators and by the form normalisation are kept, so the nightly recomputation of the aggregates gives the same
 *   figures. N comes from the project's policy; a project without a policy uses the deployment default
 *   (`RETENTION_RAW_PAYLOAD_MONTHS_DEFAULT`, 24 months unless set, 0 = keep; ADR-0027). A saved policy with
 *   `rawPayloadMonths = null` keeps the payloads.
 * - AI payload logs (default 365 d) and sent or failed notifications (default 90 d) are deleted.
 * - Raw webhook bodies of the ingestion inbox are deleted when expired.
 * The normalised columns, the aggregates and the audit log are kept. Every run writes one audit event `retention.purge`.
 */

const n = (v: unknown): number => Number(v ?? 0);
const rowsOf = async <T>(db: Executor, q: ReturnType<typeof sql>): Promise<T[]> => (await db.execute(q)).rows as T[];

// ------------------------------------------------------------------------------------------------ policies

export interface ProjectRetention {
  projectId: string;
  projectName: string;
  policy: RetentionPolicy;
  /**
   * True while the project uses the deployment defaults (no row): the policy has not been confirmed by the data
   * controller yet, and the purge applies the defaults (ADR-0027).
   */
  isDefault: boolean;
  updatedAt: string | null;
}

interface PolicyRow {
  project_id: string;
  name: string;
  superseded_payload_days: number | null;
  raw_payload_months: number | null;
  ai_log_days: number | null;
  notification_days: number | null;
  has_policy: boolean;
  updated_at: Date | null;
}

const toView = (r: PolicyRow, defaults: RetentionPolicy): ProjectRetention => ({
  projectId: r.project_id,
  projectName: r.name,
  policy: r.has_policy
    ? {
        supersededPayloadDays: n(r.superseded_payload_days),
        rawPayloadMonths: r.raw_payload_months === null ? null : n(r.raw_payload_months),
        aiLogDays: n(r.ai_log_days),
        notificationDays: n(r.notification_days),
      }
    : { ...defaults },
  isDefault: !r.has_policy,
  updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
});

/** Every project of the country with its policy (deployment defaults when none was saved). */
export async function listRetentionPolicies(
  db: Executor,
  countryId: string,
  defaults: RetentionPolicy = retentionDefaults(),
): Promise<{ defaults: RetentionPolicy; items: ProjectRetention[] }> {
  const rows = await rowsOf<PolicyRow>(
    db,
    sql`SELECT p.id AS project_id, p.name, rp.superseded_payload_days, rp.raw_payload_months, rp.ai_log_days, rp.notification_days,
               (rp.project_id IS NOT NULL) AS has_policy, rp.updated_at
          FROM projects p LEFT JOIN retention_policies rp ON rp.project_id = p.id
         WHERE p.country_id = ${countryId}::uuid ORDER BY p.name`,
  );
  return { defaults: { ...defaults }, items: rows.map((r) => toView(r, defaults)) };
}

export async function getRetentionPolicy(db: Executor, countryId: string, projectId: string, defaults: RetentionPolicy = retentionDefaults()): Promise<ProjectRetention> {
  const [row] = await rowsOf<PolicyRow>(
    db,
    sql`SELECT p.id AS project_id, p.name, rp.superseded_payload_days, rp.raw_payload_months, rp.ai_log_days, rp.notification_days,
               (rp.project_id IS NOT NULL) AS has_policy, rp.updated_at
          FROM projects p LEFT JOIN retention_policies rp ON rp.project_id = p.id
         WHERE p.id = ${projectId}::uuid AND p.country_id = ${countryId}::uuid`,
  );
  if (!row) throw new ServiceError("not_found", "Project not found");
  return toView(row, defaults);
}

/** Administrator setting (settings:manage). Fields left out keep their current value. Audited. */
export async function putRetentionPolicy(db: Db, ctx: RequestContext, input: RetentionPolicyInput, defaults: RetentionPolicy = retentionDefaults()): Promise<ProjectRetention> {
  const countryId = ctx.actor.countryId;
  return db.transaction(async (tx) => {
    const current = await getRetentionPolicy(tx, countryId, input.projectId, defaults);
    const next: RetentionPolicy = {
      supersededPayloadDays: input.supersededPayloadDays ?? current.policy.supersededPayloadDays,
      rawPayloadMonths: input.rawPayloadMonths === undefined ? current.policy.rawPayloadMonths : input.rawPayloadMonths,
      aiLogDays: input.aiLogDays ?? current.policy.aiLogDays,
      notificationDays: input.notificationDays ?? current.policy.notificationDays,
    };
    await tx.execute(sql`
      INSERT INTO retention_policies (project_id, superseded_payload_days, raw_payload_months, ai_log_days, notification_days, updated_by, updated_at)
      VALUES (${input.projectId}::uuid, ${next.supersededPayloadDays}, ${next.rawPayloadMonths}, ${next.aiLogDays}, ${next.notificationDays}, ${ctx.actor.id}::uuid, now())
      ON CONFLICT (project_id) DO UPDATE SET superseded_payload_days = EXCLUDED.superseded_payload_days, raw_payload_months = EXCLUDED.raw_payload_months,
        ai_log_days = EXCLUDED.ai_log_days, notification_days = EXCLUDED.notification_days, updated_by = EXCLUDED.updated_by, updated_at = now()`);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId,
      projectId: input.projectId,
      action: "retention.policy.update",
      entityType: "project",
      entityId: input.projectId,
      previous: { ...current.policy, isDefault: current.isDefault },
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return getRetentionPolicy(tx, countryId, input.projectId, defaults);
  });
}

// ------------------------------------------------------------------------------------------------ minimisation

/** KoBo keys always kept by the minimisation: identity, lifecycle, version and the time fallbacks of normalisation. */
export const KOBO_KEPT_KEYS: readonly string[] = [
  "_id",
  "_uuid",
  "_submission_time",
  "_xform_id_string",
  "_validation_status",
  "__version__",
  "_version_",
  "formhub/uuid",
  "meta/instanceID",
  "meta/deprecatedID",
  "meta/rootUuid",
  "start",
  "end",
  "today",
];

const FUNCTION_REF = /^\s*(?:count|first|sum)\((.+)\)\s*$/i;

/**
 * Question paths named in configuration objects (form normalisation, indicator definitions): every string, or array of
 * strings, held by a key ending in "field" or "fields" (`field`, `regionField`, `drilldownFields`...) and the values of
 * the subject `attributes`. `count(x)`,
 * `first(x)` and `sum(x)` give `x`.
 */
export function referencedFieldPaths(...configs: unknown[]): Set<string> {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v !== "string" || !v.trim()) return;
    const m = FUNCTION_REF.exec(v);
    out.add((m ? m[1]! : v).trim());
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      // Personal questions excluded from storage (ADR-0011) are never a reason to keep anything.
      if (k === "excludeFields") continue;
      // Subject attributes of the normalisation: attribute name -> question path.
      if (k === "attributes" && v && typeof v === "object" && !Array.isArray(v)) Object.values(v as Record<string, unknown>).forEach(add);
      if (/fields?$/i.test(k)) {
        if (Array.isArray(v)) v.forEach(add);
        else add(v);
      }
      walk(v);
    }
  };
  configs.forEach(walk);
  return out;
}

function related(key: string, path: string): boolean {
  return key === path || path.startsWith(`${key}/`) || key.startsWith(`${path}/`);
}

/** Copy of a raw payload with only the KoBo identifiers and the referenced questions (repeat items filtered alike). */
export function minimisePayload(payload: Record<string, unknown>, keep: ReadonlySet<string>): Record<string, unknown> {
  const paths = [...keep];
  const filter = (obj: Record<string, unknown>, top: boolean): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (top && KOBO_KEPT_KEYS.includes(k)) {
        out[k] = v;
        continue;
      }
      if (!paths.some((p) => related(k, p))) continue;
      out[k] = Array.isArray(v) ? v.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? filter(item as Record<string, unknown>, false) : item)) : v;
    }
    return out;
  };
  return filter(payload, true);
}

async function fieldsReadByProject(db: Executor, projectId: string): Promise<Set<string>> {
  const forms = await rowsOf<{ normalisation: unknown }>(db, sql`SELECT normalisation FROM forms WHERE project_id = ${projectId}::uuid`);
  const inds = await rowsOf<{ definition: unknown; drilldown_fields: string[] | null }>(
    db,
    sql`SELECT definition, drilldown_fields FROM indicators WHERE project_id = ${projectId}::uuid`,
  );
  return referencedFieldPaths(...forms.map((f) => f.normalisation), ...inds.map((i) => ({ definition: i.definition, drilldownFields: i.drilldown_fields ?? [] })));
}

// ------------------------------------------------------------------------------------------------ purge job

export interface RetentionCounts {
  supersededErased: number;
  minimised: number;
  /** Part of `minimised` done under the deployment default, for projects without a saved policy (ADR-0027). */
  minimisedByDefault: number;
  /** Projects without a saved policy at the time of the run: their purge used the deployment defaults. */
  projectsOnDefaults: number;
  aiLogsDeleted: number;
  notificationsDeleted: number;
  alertNotificationsDeleted: number;
  inboxDeleted: number;
}

const policyValue = (column: "superseded_payload_days" | "ai_log_days" | "notification_days", projectRef: ReturnType<typeof sql>, def: number) =>
  sql`COALESCE((SELECT rp.${sql.raw(column)} FROM retention_policies rp WHERE rp.project_id = ${projectRef}), ${def}::int)`;

/**
 * Daily purge (worker, `core.retention.purge`). Batched so that no transaction holds many rows; returns the counts and
 * records them in the audit event `retention.purge` (system actor), with the defaults that applied to the projects
 * without a saved policy.
 */
export async function runRetentionPurge(db: Db, opts: { now?: Date; batchSize?: number; defaults?: RetentionPolicy } = {}): Promise<RetentionCounts> {
  const now = (opts.now ?? new Date()).toISOString();
  const batch = Math.max(1, opts.batchSize ?? 1000);
  const D = opts.defaults ?? retentionDefaults();
  const counts: RetentionCounts = {
    supersededErased: 0, minimised: 0, minimisedByDefault: 0, projectsOnDefaults: 0, aiLogsDeleted: 0, notificationsDeleted: 0, alertNotificationsDeleted: 0, inboxDeleted: 0,
  };

  // 1. Superseded revisions and submissions deleted in KoBo: raw payload erased after the delay of their project.
  for (;;) {
    const r = await db.execute(sql`
      UPDATE submissions s SET payload = '{}'::jsonb, payload_purged_at = ${now}::timestamptz, payload_purge_kind = 'erased',
             collected_by = NULL, attachments = '[]'::jsonb
       WHERE (s.id, s.submitted_at) IN (
         SELECT c.id, c.submitted_at FROM submissions c
          WHERE (c.superseded_by IS NOT NULL OR c.kobo_deleted_at IS NOT NULL)
            AND c.payload_purge_kind IS DISTINCT FROM 'erased'
            AND COALESCE(c.superseded_at, c.kobo_deleted_at, c.lifecycle_changed_at, c.ingested_at)
                < ${now}::timestamptz - make_interval(days => ${policyValue("superseded_payload_days", sql`c.project_id`, D.supersededPayloadDays)})
          LIMIT ${batch})`);
    const done = n(r.rowCount);
    counts.supersededErased += done;
    if (done < batch) break;
  }

  // 2. Minimisation of every raw payload older than N months: N of the project's policy, or the deployment default for
  //    a project without a policy (ADR-0027); a saved policy with NULL keeps the payloads.
  const projects = await rowsOf<{ project_id: string; months: number | null; has_policy: boolean }>(
    db,
    sql`SELECT p.id AS project_id, rp.raw_payload_months AS months, (rp.project_id IS NOT NULL) AS has_policy
          FROM projects p LEFT JOIN retention_policies rp ON rp.project_id = p.id ORDER BY p.id`,
  );
  counts.projectsOnDefaults = projects.filter((p) => !p.has_policy).length;
  for (const p of projects) {
    const months = p.has_policy ? p.months : D.rawPayloadMonths;
    if (months === null) continue;
    const keep = await fieldsReadByProject(db, p.project_id);
    for (;;) {
      // submitted_at is read as text so that the update matches it to the microsecond (and targets one partition).
      const rows = await rowsOf<{ id: string; at: string; payload: Record<string, unknown> }>(
        db,
        sql`SELECT id, submitted_at::text AS at, payload FROM submissions
             WHERE project_id = ${p.project_id}::uuid AND payload_purged_at IS NULL
               AND submitted_at < ${now}::timestamptz - make_interval(months => ${n(months)}::int)
             ORDER BY submitted_at, id LIMIT ${batch}`,
      );
      for (const row of rows) {
        const slim = minimisePayload(row.payload ?? {}, keep);
        await db.execute(sql`UPDATE submissions SET payload = ${JSON.stringify(slim)}::jsonb, payload_purged_at = ${now}::timestamptz, payload_purge_kind = 'minimised', collected_by = NULL
                              WHERE id = ${row.id}::uuid AND submitted_at = ${row.at}::timestamptz`);
      }
      counts.minimised += rows.length;
      if (!p.has_policy) counts.minimisedByDefault += rows.length;
      if (rows.length < batch) break;
    }
  }

  // 3. AI payload logs (the audit event ai.payload.send keeps the payload hash).
  counts.aiLogsDeleted = n(
    (
      await db.execute(sql`DELETE FROM ai_payload_logs l
        WHERE l.created_at < ${now}::timestamptz - make_interval(days => ${policyValue("ai_log_days", sql`l.project_id`, D.aiLogDays)})`)
    ).rowCount,
  );

  // 4. Notifications already sent or given up.
  counts.notificationsDeleted = n(
    (
      await db.execute(sql`DELETE FROM notification_outbox o WHERE o.status IN ('sent', 'failed', 'cancelled')
        AND o.created_at < ${now}::timestamptz - make_interval(days => ${policyValue("notification_days", sql`o.project_id`, D.notificationDays)})`)
    ).rowCount,
  );
  counts.alertNotificationsDeleted = n(
    (
      await db.execute(sql`DELETE FROM alert_notifications a WHERE a.status IN ('sent', 'failed', 'migrated')
        AND a.created_at < ${now}::timestamptz - make_interval(days => ${policyValue("notification_days", sql`a.project_id`, D.notificationDays)})`)
    ).rowCount,
  );

  // 5. Webhook bodies never processed (worker down): KoBo still holds them, the catch-up recovers them. The ingestion
  //    worker also sweeps them every hour (INBOX_FALLBACK_TTL_HOURS, ADR-0027); this pass is the safety net.
  counts.inboxDeleted = n((await db.execute(sql`DELETE FROM ingestion_inbox WHERE expires_at < ${now}::timestamptz`)).rowCount);

  // The audit event carries the defaults that applied, so that a later reader can tell which rule erased what.
  await recordAudit(db, { actor: null, action: "retention.purge", entityType: "retention", entityId: null, next: { ...counts, defaults: D } });
  return counts;
}

// ------------------------------------------------------------------------------------------------ one person's data

export interface SubmissionMatch {
  id: string;
  koboUuid: string;
  koboId: number | null;
  rootUuid: string | null;
  formId: string;
  formName: string;
  projectId: string | null;
  submittedAt: string;
  live: boolean;
  payloadPurgedAt: string | null;
  payloadPurgeKind: "erased" | "minimised" | null;
}

/**
 * Every stored revision of one KoBo submission of the country, by `_uuid` (the submission, its root or the revision it
 * replaced) or by numeric `_id`. Metadata only: the payload is never returned.
 */
export async function findSubmissions(db: Executor, countryId: string, ref: SubmissionRef): Promise<SubmissionMatch[]> {
  const where = ref.koboUuid
    ? sql`(s.kobo_uuid = ${ref.koboUuid}::uuid OR s.root_uuid = ${ref.koboUuid}::uuid OR s.deprecated_uuid = ${ref.koboUuid}::uuid)`
    : sql`s.kobo_id = ${ref.koboId!}`;
  const rows = await rowsOf<{
    id: string;
    kobo_uuid: string;
    kobo_id: string | number | null;
    root_uuid: string | null;
    form_id: string;
    form_name: string;
    project_id: string | null;
    submitted_at: Date;
    live: boolean;
    payload_purged_at: Date | null;
    payload_purge_kind: "erased" | "minimised" | null;
  }>(
    db,
    sql`SELECT s.id, s.kobo_uuid, s.kobo_id, s.root_uuid, s.form_id, f.name AS form_name, s.project_id, s.submitted_at,
               (s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL) AS live, s.payload_purged_at, s.payload_purge_kind
          FROM submissions s JOIN forms f ON f.id = s.form_id
         WHERE s.country_id = ${countryId}::uuid AND ${where}
         ORDER BY s.submitted_at, s.id`,
  );
  return rows.map((r) => ({
    id: r.id,
    koboUuid: r.kobo_uuid,
    koboId: r.kobo_id === null ? null : Number(r.kobo_id),
    rootUuid: r.root_uuid,
    formId: r.form_id,
    formName: r.form_name,
    projectId: r.project_id,
    submittedAt: new Date(r.submitted_at).toISOString(),
    live: r.live,
    payloadPurgedAt: r.payload_purged_at ? new Date(r.payload_purged_at).toISOString() : null,
    payloadPurgeKind: r.payload_purge_kind,
  }));
}

/**
 * Right to erasure (law 2014-038): erases the raw payload of every stored revision of one KoBo submission, with the
 * enumerator name, the coordinates and the attachment references, and drops any waiting webhook body. The normalised
 * place, date and counts stay (aggregates). Audited as `retention.erase_submission` with the reason, never the content.
 * The submission must also be deleted in KoBo, otherwise the next catch-up stores it again (runbook).
 */
export async function eraseSubmission(db: Db, ctx: RequestContext, input: EraseSubmissionInput): Promise<{ erased: number; submissions: SubmissionMatch[] }> {
  const countryId = ctx.actor.countryId;
  const ref: SubmissionRef = input.koboUuid ? { koboUuid: input.koboUuid } : { koboId: input.koboId! };
  return db.transaction(async (tx) => {
    const found = await findSubmissions(tx, countryId, ref);
    if (!found.length) throw new ServiceError("not_found", "No stored submission matches");
    const now = new Date().toISOString();
    const ids = `{${found.map((s) => s.id).join(",")}}`;
    await tx.execute(sql`UPDATE submissions SET payload = '{}'::jsonb, payload_purged_at = ${now}::timestamptz, payload_purge_kind = 'erased',
                                collected_by = NULL, latitude = NULL, longitude = NULL, attachments = '[]'::jsonb
                          WHERE country_id = ${countryId}::uuid AND id = ANY(${ids}::uuid[])`);
    const uuids = [...new Set(found.flatMap((s) => [s.koboUuid, s.rootUuid].filter((x): x is string => Boolean(x))))];
    const inbox = await tx.execute(sql`DELETE FROM ingestion_inbox WHERE country_id = ${countryId}::uuid AND kobo_uuid = ANY(${`{${uuids.join(",")}}`}::uuid[])`);
    const projectIds = [...new Set(found.map((s) => s.projectId).filter(Boolean))];
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId,
      projectId: projectIds.length === 1 ? projectIds[0] : null,
      action: "retention.erase_submission",
      entityType: "submission",
      entityId: input.koboUuid ?? String(input.koboId),
      next: { reason: input.reason, submissions: found.length, submissionIds: found.map((s) => s.id), inboxDeleted: n(inbox.rowCount) },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return { erased: found.length, submissions: await findSubmissions(tx, countryId, ref) };
  });
}
