import { asc, eq, inArray } from "drizzle-orm";
import { accessibleProjectIds, can, projectRoundSchema, type CreateProjectInput, type ProjectRound } from "@mdp/shared";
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
  const raw = (project.settings as { rounds?: unknown } | null)?.rounds;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const parsed = projectRoundSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}
