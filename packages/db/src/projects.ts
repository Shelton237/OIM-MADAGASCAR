import { asc, eq, inArray } from "drizzle-orm";
import {
  accessibleProjectIds,
  can,
  projectRoundSchema,
  type CreateProjectInput,
  type ProjectRound,
  type SaveProjectRoundInput,
  type UpdateProjectInput,
} from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, getDefaultCountryId, type RequestContext, type SessionUser } from "./context";
import { isUniqueViolation, ServiceError } from "./errors";
import { projects, type ProjectRow } from "./schema";

export interface ProjectView {
  id: string;
  countryId: string;
  code: string;
  name: string;
  description: string | null;
  status: string;
  createdAt: Date;
}

export function projectView(p: ProjectRow): ProjectView {
  return {
    id: p.id,
    countryId: p.countryId,
    code: p.code,
    name: p.name,
    description: p.description,
    status: p.status,
    createdAt: p.createdAt,
  };
}

export async function createProject(db: Db, ctx: RequestContext, input: CreateProjectInput): Promise<ProjectView> {
  if (!can(ctx.actor, "project:create")) throw new ServiceError("forbidden", "Not allowed to create projects");
  const countryId = input.countryId ?? (await getDefaultCountryId(db));
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(projects)
        .values({ countryId, code: input.code, name: input.name, description: input.description ?? null, createdBy: ctx.actor.id })
        .returning();
      const view = projectView(row as ProjectRow);
      await recordAudit(tx, {
        actor: auditActor(ctx.actor),
        countryId,
        projectId: view.id,
        action: "project.create",
        entityType: "project",
        entityId: view.id,
        next: view,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return view;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "A project with this code already exists");
    throw err;
  }
}

/** Projects the user may read; administrators see every project. */
export async function listProjects(db: Executor, user: SessionUser): Promise<ProjectView[]> {
  const ids = accessibleProjectIds(user, "project:read");
  if (ids !== "all" && ids.length === 0) return [];
  const rows =
    ids === "all"
      ? await db.select().from(projects).orderBy(asc(projects.name))
      : await db.select().from(projects).where(inArray(projects.id, ids)).orderBy(asc(projects.name));
  return rows.filter((p) => can(user, "project:read", p)).map(projectView);
}

/** Returns the project row or throws not_found: unauthorised callers cannot tell whether it exists. */
export async function requireProject(
  db: Executor,
  user: SessionUser,
  projectId: string,
  action: Parameters<typeof can>[1] = "project:read",
): Promise<ProjectRow> {
  const [row] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!row || !can(user, "project:read", row)) throw new ServiceError("not_found", "Project not found");
  if (!can(user, action, row)) throw new ServiceError("forbidden", "Not allowed");
  return row;
}

/**
 * Rounds of a project, read from projects.settings.rounds (array of { id, label, from, to, status }).
 * Invalid entries are ignored; a project without the key has no round.
 */
export async function listProjectRounds(db: Executor, user: SessionUser, projectId: string): Promise<ProjectRound[]> {
  const project = await requireProject(db, user, projectId);
  return readRounds(project.settings);
}

function readRounds(settings: unknown): ProjectRound[] {
  const raw = (settings as { rounds?: unknown } | null)?.rounds;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const parsed = projectRoundSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Renames, describes, archives or restores a project. Nothing is deleted: an archived project keeps its forms, data,
 * members and history. The code is the stable identifier of the project and cannot be changed here.
 */
export async function updateProject(db: Db, ctx: RequestContext, projectId: string, input: UpdateProjectInput): Promise<ProjectView> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
    if (!before || !can(ctx.actor, "project:read", before)) throw new ServiceError("not_found", "Project not found");
    if (!can(ctx.actor, "project:update", before)) throw new ServiceError("forbidden", "Not allowed to update this project");
    const changes: Partial<Pick<ProjectRow, "name" | "description" | "status">> = {};
    if (input.name !== undefined && input.name !== before.name) changes.name = input.name;
    if (input.description !== undefined && (input.description ?? null) !== before.description) changes.description = input.description ?? null;
    if (input.status !== undefined && input.status !== before.status) changes.status = input.status;
    if (Object.keys(changes).length === 0) return projectView(before);
    const [after] = await tx
      .update(projects)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();
    const view = projectView(after as ProjectRow);
    const action = changes.status === "archived" ? "project.archive" : changes.status === "active" ? "project.restore" : "project.update";
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: before.countryId,
      projectId,
      action,
      entityType: "project",
      entityId: projectId,
      previous: projectView(before),
      next: view,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Creates a round (no `id`) or updates one (known `id`) in projects.settings.rounds. The identifier of a new round is
 * assigned here. Rounds are not deleted: a finished round is closed or published, so past reports stay explainable.
 */
export async function saveProjectRound(db: Db, ctx: RequestContext, projectId: string, input: SaveProjectRoundInput): Promise<ProjectRound> {
  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
    if (!project || !can(ctx.actor, "project:read", project)) throw new ServiceError("not_found", "Project not found");
    if (!can(ctx.actor, "project:update", project)) throw new ServiceError("forbidden", "Not allowed to update this project");
    const settings = (project.settings ?? {}) as Record<string, unknown>;
    const rounds = readRounds(settings);
    const existing = input.id ? rounds.find((r) => r.id === input.id) : undefined;
    if (input.id && !existing) throw new ServiceError("not_found", "Round not found");
    if (rounds.some((r) => r.id !== existing?.id && r.label.trim().toLowerCase() === input.label.toLowerCase())) {
      throw new ServiceError("conflict", "A round with this name already exists in the project");
    }
    let id = existing?.id;
    if (!id) {
      let n = rounds.length + 1;
      while (rounds.some((r) => r.id === `round-${n}`)) n += 1;
      id = `round-${n}`;
    }
    const round: ProjectRound = { id, label: input.label, from: input.from, to: input.to, status: input.status };
    const next = existing ? rounds.map((r) => (r.id === id ? round : r)) : [...rounds, round];
    await tx
      .update(projects)
      .set({ settings: { ...settings, rounds: next }, updatedAt: new Date() })
      .where(eq(projects.id, projectId));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId,
      action: existing ? "project.round.update" : "project.round.create",
      entityType: "project_round",
      entityId: id,
      previous: existing ?? null,
      next: round,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return round;
  });
}

