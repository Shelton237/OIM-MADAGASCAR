import { sql } from "drizzle-orm";
import { auditActor, recordAudit, requireProject, ServiceError, type Db, type Executor, type RequestContext, type SessionUser } from "@mdp/db";
import {
  isEmailRecipient,
  recipientSchema,
  type CreateThresholdInput,
  type DatasetState,
  type Recipient,
  type Severity,
  type ThresholdRule,
  type ThresholdView,
  type UnitLevel,
  type UpdateThresholdInput,
} from "@mdp/shared";
import { findIndicator } from "./indicators";
import { rows, textArray, uuidArray } from "./source";

/** Threshold configuration (R-AL-1, R-AL-2, R-AL-3, R-AL-6): editable through the API, every change audited. */

interface ThresholdRecord {
  id: string;
  country_id: string;
  project_id: string;
  indicator_id: string;
  indicator_code: string;
  name: string;
  rule: ThresholdRule;
  target_level: UnitLevel;
  target_ids: string[] | null;
  overrides: ThresholdView["overrides"];
  severity: Severity;
  min_repeat_minutes: number;
  recipients: Recipient[];
  states: DatasetState[];
  enabled: boolean;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT = sql`
  SELECT t.id, t.country_id, t.project_id, t.indicator_id, i.code AS indicator_code, t.name, t.rule, t.target_level, t.target_ids,
         t.overrides, t.severity, t.min_repeat_minutes, t.recipients, t.states, t.enabled, t.created_by, t.created_at, t.updated_at
  FROM thresholds t JOIN indicators i ON i.id = t.indicator_id`;

export function thresholdView(r: ThresholdRecord): ThresholdView {
  return {
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    indicatorId: r.indicator_id,
    indicatorCode: r.indicator_code,
    rule: r.rule,
    targetLevel: r.target_level,
    targetIds: r.target_ids,
    overrides: r.overrides,
    severity: r.severity,
    minRepeatMinutes: r.min_repeat_minutes,
    recipients: r.recipients,
    states: r.states,
    enabled: r.enabled,
    createdBy: r.created_by,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

async function find(db: Executor, id: string): Promise<ThresholdRecord | null> {
  const [r] = await rows<ThresholdRecord>(db, sql`${SELECT} WHERE t.id = ${id}::uuid`);
  return r ?? null;
}

export async function requireThreshold(db: Executor, user: SessionUser, id: string, action: Parameters<typeof requireProject>[3] = "data:read"): Promise<ThresholdRecord> {
  const rec = await find(db, id);
  if (!rec) throw new ServiceError("not_found", "Threshold not found");
  await requireProject(db, user, rec.project_id, action);
  return rec;
}

export async function listThresholds(db: Executor, user: SessionUser, projectId: string): Promise<ThresholdView[]> {
  await requireProject(db, user, projectId, "data:read");
  const list = await rows<ThresholdRecord>(db, sql`${SELECT} WHERE t.project_id = ${projectId}::uuid ORDER BY t.name`);
  return list.map(thresholdView);
}

/** E-mail entries must be addresses; user entries must be members of the project (or administrators). */
async function checkRecipients(db: Executor, projectId: string, list: Recipient[]): Promise<void> {
  const userIds: string[] = [];
  for (const r of list) {
    recipientSchema.parse(r);
    if (isEmailRecipient(r)) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.address)) throw new ServiceError("validation_failed", `Invalid e-mail address: ${r.address}`);
    } else if (r.kind === "user") userIds.push(r.userId);
  }
  if (!userIds.length) return;
  const found = await rows<{ user_id: string }>(
    db,
    sql`SELECT DISTINCT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.user_id = ANY(${uuidArray(userIds)}) AND u.status = 'active'
          AND (m.project_id = ${projectId}::uuid OR (m.project_id IS NULL AND m.role = 'administrator'))`,
  );
  const ok = new Set(found.map((f) => f.user_id));
  const unknown = userIds.filter((id) => !ok.has(id));
  if (unknown.length) throw new ServiceError("validation_failed", "Recipient is not a member of the project", { userIds: unknown });
}

async function checkIndicator(db: Executor, projectId: string, indicatorId: string): Promise<void> {
  const ind = await findIndicator(db, indicatorId);
  if (!ind || ind.project_id !== projectId) throw new ServiceError("validation_failed", "Unknown indicator for this project");
  if (ind.kind === "breakdown") throw new ServiceError("validation_failed", "A breakdown indicator cannot carry a threshold");
  if (ind.status !== "active") throw new ServiceError("validation_failed", "Indicator is archived");
}

export async function createThreshold(db: Db, ctx: RequestContext, input: CreateThresholdInput): Promise<ThresholdView> {
  const project = await requireProject(db, ctx.actor, input.projectId, "threshold:manage");
  await checkIndicator(db, project.id, input.indicatorId);
  await checkRecipients(db, project.id, input.recipients);
  return db.transaction(async (tx) => {
    const [c] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO thresholds (country_id, project_id, indicator_id, name, rule, target_level, target_ids, overrides, severity,
            min_repeat_minutes, recipients, states, enabled, created_by)
          VALUES (${project.countryId}::uuid, ${project.id}::uuid, ${input.indicatorId}::uuid, ${input.name}, ${JSON.stringify(input.rule)}::jsonb,
            ${input.targetLevel}, ${input.targetIds ? uuidArray(input.targetIds) : sql`NULL::uuid[]`}, ${JSON.stringify(input.overrides)}::jsonb,
            ${input.severity}, ${input.minRepeatMinutes}, ${JSON.stringify(input.recipients)}::jsonb, ${textArray(input.states)}, ${input.enabled}, ${ctx.actor.id}::uuid)
          RETURNING id`,
    );
    const view = thresholdView((await find(tx, c!.id))!);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId: project.id,
      action: "threshold.create",
      entityType: "threshold",
      entityId: view.id,
      next: view,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** Writes previous and new values to the audit log in the same transaction (R-AL-6). */
export async function updateThreshold(db: Db, ctx: RequestContext, id: string, input: UpdateThresholdInput): Promise<ThresholdView> {
  const cur = await requireThreshold(db, ctx.actor, id, "threshold:manage");
  if (input.indicatorId && input.indicatorId !== cur.indicator_id) await checkIndicator(db, cur.project_id, input.indicatorId);
  if (input.recipients) await checkRecipients(db, cur.project_id, input.recipients);
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE thresholds SET
        name = ${input.name ?? cur.name},
        indicator_id = ${(input.indicatorId ?? cur.indicator_id)}::uuid,
        rule = ${JSON.stringify(input.rule ?? cur.rule)}::jsonb,
        target_level = ${input.targetLevel ?? cur.target_level},
        target_ids = ${input.targetIds !== undefined ? (input.targetIds ? uuidArray(input.targetIds) : sql`NULL::uuid[]`) : cur.target_ids ? uuidArray(cur.target_ids) : sql`NULL::uuid[]`},
        overrides = ${JSON.stringify(input.overrides ?? cur.overrides)}::jsonb,
        severity = ${input.severity ?? cur.severity},
        min_repeat_minutes = ${input.minRepeatMinutes ?? cur.min_repeat_minutes},
        recipients = ${JSON.stringify(input.recipients ?? cur.recipients)}::jsonb,
        states = ${textArray(input.states ?? cur.states)},
        enabled = ${input.enabled ?? cur.enabled},
        updated_at = now()
      WHERE id = ${id}::uuid`);
    const next = thresholdView((await find(tx, id))!);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: cur.country_id,
      projectId: cur.project_id,
      action: "threshold.update",
      entityType: "threshold",
      entityId: id,
      previous: thresholdView(cur),
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return next;
  });
}

export async function deleteThreshold(db: Db, ctx: RequestContext, id: string): Promise<void> {
  const cur = await requireThreshold(db, ctx.actor, id, "threshold:manage");
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM thresholds WHERE id = ${id}::uuid`);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: cur.country_id,
      projectId: cur.project_id,
      action: "threshold.delete",
      entityType: "threshold",
      entityId: id,
      previous: thresholdView(cur),
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
}

export { find as findThresholdRecord };
export type { ThresholdRecord };
