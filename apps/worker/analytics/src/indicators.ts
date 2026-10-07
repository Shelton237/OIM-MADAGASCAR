import { sql } from "drizzle-orm";
import {
  auditActor,
  isUniqueViolation,
  recordAudit,
  requireProject,
  ServiceError,
  type Db,
  type Executor,
  type RequestContext,
  type SessionUser,
} from "@mdp/db";
import {
  accessibleProjectIds,
  indicatorDefinitionSchema,
  type Classification,
  type CreateIndicatorInput,
  type IndicatorDefinition,
  type IndicatorKind,
  type IndicatorView,
  type LocalizedText,
  type UpdateIndicatorInput,
} from "@mdp/shared";
import { rows, uuidArray } from "./source";

/** Raw `indicators` row joined with its run, as read by every analytics service. */
export interface IndicatorRecord {
  id: string;
  country_id: string;
  project_id: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText | null;
  unit: LocalizedText | null;
  form_key: string | null;
  kind: IndicatorKind;
  definition: IndicatorDefinition;
  classification: Classification;
  display: IndicatorView["display"];
  drilldown_fields: string[];
  status: "active" | "archived";
  version: number;
  rebuild_pending: boolean;
  created_at: Date;
  updated_at: Date;
  computed_at: Date | null;
}

const SELECT = sql`
  SELECT i.id, i.country_id, i.project_id, i.code, i.name, i.description, i.unit, i.form_key, i.kind, i.definition,
         i.classification, i.display, i.drilldown_fields, i.status, i.version, i.rebuild_pending, i.created_at, i.updated_at,
         r.computed_at
  FROM indicators i LEFT JOIN indicator_runs r ON r.indicator_id = i.id`;

export function indicatorView(r: IndicatorRecord): IndicatorView {
  return {
    id: r.id,
    projectId: r.project_id,
    code: r.code,
    name: r.name,
    description: r.description,
    unit: r.unit,
    formKey: r.form_key,
    definition: r.definition,
    kind: r.kind,
    classification: r.classification,
    display: { ...({ decimals: 0, kpi: false, sortOrder: 100, direction: "neutral", mapLayer: false } as IndicatorView["display"]), ...r.display },
    drilldownFields: r.drilldown_fields,
    status: r.status,
    version: r.version,
    rebuildPending: r.rebuild_pending,
    computedAt: r.computed_at ? r.computed_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function findIndicator(db: Executor, id: string): Promise<IndicatorRecord | null> {
  const [r] = await rows<IndicatorRecord>(db, sql`${SELECT} WHERE i.id = ${id}::uuid`);
  return r ?? null;
}

/** Loads an indicator the user may read (404 otherwise, so ids cannot be probed). */
export async function requireIndicator(db: Executor, user: SessionUser, id: string, action: Parameters<typeof requireProject>[3] = "data:read"): Promise<IndicatorRecord> {
  const rec = await findIndicator(db, id);
  if (!rec) throw new ServiceError("not_found", "Indicator not found");
  await requireProject(db, user, rec.project_id, action);
  return rec;
}

export async function listIndicators(
  db: Executor,
  user: SessionUser,
  projectId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<IndicatorView[]> {
  await requireProject(db, user, projectId, "data:read");
  const list = await rows<IndicatorRecord>(
    db,
    sql`${SELECT} WHERE i.project_id = ${projectId}::uuid ${opts.includeArchived ? sql`` : sql`AND i.status = 'active'`}
        ORDER BY COALESCE((i.display->>'sortOrder')::int, 100), i.code`,
  );
  return list.map(indicatorView);
}

/** Indicators of several projects the user may read, e.g. for a layer selector across projects (R-MP-7). */
export async function listReadableIndicators(db: Executor, user: SessionUser): Promise<IndicatorView[]> {
  const ids = accessibleProjectIds(user, "data:read");
  if (ids !== "all" && ids.length === 0) return [];
  const list = await rows<IndicatorRecord>(
    db,
    ids === "all"
      ? sql`${SELECT} WHERE i.status = 'active' ORDER BY i.code`
      : sql`${SELECT} WHERE i.status = 'active' AND i.project_id = ANY(${uuidArray(ids)}) ORDER BY i.code`,
  );
  return list.map(indicatorView);
}

export async function createIndicator(db: Db, ctx: RequestContext, input: CreateIndicatorInput): Promise<IndicatorView> {
  const project = await requireProject(db, ctx.actor, input.projectId, "project:update");
  const definition = indicatorDefinitionSchema.parse(input.definition);
  try {
    return await db.transaction(async (tx) => {
      const [created] = await rows<{ id: string }>(
        tx,
        sql`INSERT INTO indicators (country_id, project_id, code, name, description, unit, form_key, kind, definition, classification, display, drilldown_fields, created_by)
            VALUES (${project.countryId}::uuid, ${project.id}::uuid, ${input.code}, ${JSON.stringify(input.name)}::jsonb,
              ${input.description ? JSON.stringify(input.description) : null}::jsonb, ${input.unit ? JSON.stringify(input.unit) : null}::jsonb,
              ${input.formKey}, ${definition.kind}, ${JSON.stringify(definition)}::jsonb, ${JSON.stringify(input.classification)}::jsonb,
              ${JSON.stringify(input.display)}::jsonb, ${sql.raw(pgTextArray(input.drilldownFields))}, ${ctx.actor.id}::uuid)
            RETURNING id`,
      );
      const view = indicatorView((await findIndicator(tx, created!.id))!);
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId: project.countryId,
        projectId: project.id,
        action: "indicator.create",
        entityType: "indicator",
        entityId: view.id,
        next: view,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return view;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "An indicator with this code already exists in the project");
    throw err;
  }
}

/** Text array literal; elements are validated field paths (letters, digits, _ - . /), never free text. */
export function pgTextArray(values: readonly string[]): string {
  for (const v of values) if (!/^[A-Za-z0-9_\-./]+$/.test(v)) throw new ServiceError("validation_failed", `Invalid field name: ${v}`);
  return `ARRAY[${values.map((v) => `'${v}'`).join(",")}]::text[]`;
}

export async function updateIndicator(db: Db, ctx: RequestContext, id: string, input: UpdateIndicatorInput): Promise<IndicatorView> {
  const current = await requireIndicator(db, ctx.actor, id, "project:update");
  const definition = input.definition ? indicatorDefinitionSchema.parse(input.definition) : current.definition;
  const formKey = input.formKey !== undefined ? input.formKey : current.form_key;
  const rebuild = JSON.stringify(definition) !== JSON.stringify(current.definition) || formKey !== current.form_key;
  const reactivated = input.status === "active" && current.status === "archived";
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE indicators SET
        name = ${JSON.stringify(input.name ?? current.name)}::jsonb,
        description = ${JSON.stringify(input.description !== undefined ? input.description : current.description)}::jsonb,
        unit = ${JSON.stringify(input.unit !== undefined ? input.unit : current.unit)}::jsonb,
        form_key = ${formKey}, kind = ${definition.kind}, definition = ${JSON.stringify(definition)}::jsonb,
        classification = ${JSON.stringify(input.classification ?? current.classification)}::jsonb,
        display = ${JSON.stringify(input.display ?? current.display)}::jsonb,
        drilldown_fields = ${sql.raw(pgTextArray(input.drilldownFields ?? current.drilldown_fields))},
        status = ${input.status ?? current.status},
        version = version + ${rebuild ? 1 : 0},
        rebuild_pending = ${rebuild || reactivated || current.rebuild_pending},
        updated_at = now()
      WHERE id = ${id}::uuid`);
    const next = indicatorView((await findIndicator(tx, id))!);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: current.country_id,
      projectId: current.project_id,
      action: input.status === "archived" && current.status !== "archived" ? "indicator.archive" : "indicator.update",
      entityType: "indicator",
      entityId: id,
      previous: indicatorView(current),
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return next;
  });
}
