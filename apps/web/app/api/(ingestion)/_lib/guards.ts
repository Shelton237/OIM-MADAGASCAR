import { eq } from "drizzle-orm";
import { accessibleProjectIds, can, isAdministrator, uuidSchema } from "@mdp/shared";
import { projects, ServiceError, type Db, type RequestContext, type SessionUser } from "@mdp/db";
import { contextFor, requirePermission, requireSession } from "@mdp/db/http";

/** Shared guards of the ingestion routes. Every handler authenticates, then checks `can()` on the server (R-NF-11). */

export async function begin(req: Request, db: Db, requestId: string): Promise<{ user: SessionUser; ctx: RequestContext }> {
  const session = await requireSession(req, db);
  return { user: session.user, ctx: contextFor(session, req, requestId) };
}

/** Platform-wide connector administration (KoBo settings, geographic reference). */
export function requireConnectorAdmin(user: SessionUser): void {
  requirePermission(user, "connector:manage");
}

export async function projectRef(db: Db, projectId: string): Promise<{ id: string; countryId: string }> {
  const [p] = await db.select({ id: projects.id, countryId: projects.countryId }).from(projects).where(eq(projects.id, projectId));
  if (!p) throw new ServiceError("not_found", "Project not found");
  return p;
}

/** `form:map` on the project, or connector administration. Unmapped forms are administrators' business. */
export async function canManageProject(db: Db, user: SessionUser, projectId: string | null): Promise<boolean> {
  if (isAdministrator(user)) return true;
  if (!projectId) return false;
  return can(user, "form:map", await projectRef(db, projectId));
}

export async function requireFormAccess(db: Db, user: SessionUser, projectId: string | null): Promise<void> {
  if (!(await canManageProject(db, user, projectId))) throw new ServiceError("forbidden", "Not allowed");
}

/** Projects whose forms, journal and quarantine the user may see: "all" for administrators. */
export function visibleProjects(user: SessionUser): string[] | "all" {
  return accessibleProjectIds(user, "form:map");
}

/** Quarantine entries may be resolved by administrators and by managers of one of the entry's projects. */
export function quarantineGuard(user: SessionUser): (entry: { projectIds: string[] }) => boolean {
  const scope = visibleProjects(user);
  return (entry) => scope === "all" || entry.projectIds.some((p) => scope.includes(p));
}

export const id =(v: string): string => uuidSchema.parse(v);
