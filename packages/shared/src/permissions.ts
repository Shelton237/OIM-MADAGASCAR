import type { Role, UserStatus } from "./roles";

/** Actions scoped to a project. */
export const PROJECT_ACTIONS = [
  "project:read",
  "project:update",
  "project:manage_members",
  "data:read",
  "data:edit",
  "data:comment",
  "data:validate",
  "dashboard:build",
  "report:draft",
  "report:publish",
  "threshold:manage",
  "form:map",
  "export:run",
  "audit:read",
  // Validation workflow (R-VW-1..6)
  "dataset:manage",
  "dataset:transition",
  "comment:write",
  "comment:resolve",
  "workflow:configure",
] as const;

/** Actions that are not tied to a project; only the administrator role holds them. */
export const GLOBAL_ACTIONS = [
  "project:create",
  "user:manage",
  "settings:manage",
  "connector:manage",
  "audit:read_all",
] as const;

export type ProjectAction = (typeof PROJECT_ACTIONS)[number];
export type GlobalAction = (typeof GLOBAL_ACTIONS)[number];
export type Action = ProjectAction | GlobalAction;

/**
 * Role to project-action matrix. Permissions are additive: a user's rights on a project
 * are the union of the roles granted on that very project. Nothing is inherited across projects.
 */
export const ROLE_PROJECT_ACTIONS: Record<Exclude<Role, "administrator">, readonly ProjectAction[]> = {
  country_analyst: [
    "project:read",
    "data:read",
    "data:edit",
    "data:comment",
    "dashboard:build",
    "report:draft",
    "report:publish",
    "export:run",
    "dataset:manage",
    "dataset:transition",
    "comment:write",
    "comment:resolve",
  ],
  hq_reviewer: [
    "project:read",
    "data:read",
    "data:comment",
    "data:validate",
    "dataset:transition",
    "comment:write",
    "comment:resolve",
  ],
  // Regional DTM team (ADR-0025): reads and comments like the HQ reviewer; which transition it may perform
  // (the regional level) comes from the workflow configuration, not from this matrix.
  regional_reviewer: [
    "project:read",
    "data:read",
    "data:comment",
    "data:validate",
    "dataset:transition",
    "comment:write",
    "comment:resolve",
  ],
  project_manager: [
    "project:read",
    "project:update",
    "project:manage_members",
    "data:read",
    "data:comment",
    "dashboard:build",
    "threshold:manage",
    "form:map",
    "export:run",
    "audit:read",
    "dataset:manage",
    "dataset:transition",
    "comment:write",
    "comment:resolve",
    "workflow:configure",
  ],
};

/** Roles whose access is limited to projects of the user's own country (SRS section 3). */
const COUNTRY_BOUND_ROLES: readonly Role[] = ["country_analyst", "project_manager"];

export interface Membership {
  /** null only for the administrator role (platform-wide). */
  projectId: string | null;
  role: Role;
}

export interface AuthUser {
  id: string;
  countryId: string;
  status: UserStatus;
  memberships: readonly Membership[];
}

export interface ProjectRef {
  id: string;
  countryId: string;
}

export function isGlobalAction(action: Action): action is GlobalAction {
  return (GLOBAL_ACTIONS as readonly string[]).includes(action);
}

export function isAdministrator(user: AuthUser): boolean {
  return user.status === "active" && user.memberships.some((m) => m.role === "administrator" && m.projectId === null);
}

/**
 * Single authorisation entry point. Must be called server-side before any data access or mutation (R-NF-11).
 * Default deny: disabled users, unknown projects and missing grants all return false.
 */
export function can(user: AuthUser | null | undefined, action: Action, project?: ProjectRef | null): boolean {
  if (!user || user.status !== "active") return false;
  if (isAdministrator(user)) return true;
  if (isGlobalAction(action)) return false;
  if (!project) return false;

  for (const m of user.memberships) {
    if (m.projectId !== project.id || m.role === "administrator") continue;
    if (COUNTRY_BOUND_ROLES.includes(m.role) && user.countryId !== project.countryId) continue;
    if (ROLE_PROJECT_ACTIONS[m.role].includes(action as ProjectAction)) return true;
  }
  return false;
}

/**
 * Roles the user effectively holds on a project: the grants on that very project (country-bound roles
 * only within their own country), plus "administrator" for platform administrators. Empty when disabled.
 */
export function rolesOnProject(user: AuthUser, project: ProjectRef): Role[] {
  if (user.status !== "active") return [];
  const roles = new Set<Role>();
  if (isAdministrator(user)) roles.add("administrator");
  for (const m of user.memberships) {
    if (m.projectId !== project.id || m.role === "administrator") continue;
    if (COUNTRY_BOUND_ROLES.includes(m.role) && user.countryId !== project.countryId) continue;
    roles.add(m.role);
  }
  return [...roles];
}

/** Ids of the projects on which the user holds `action`; "all" for administrators. Use it to filter list queries. */
export function accessibleProjectIds(user: AuthUser, action: ProjectAction): string[] | "all" {
  if (isAdministrator(user)) return "all";
  if (user.status !== "active") return [];
  const ids = new Set<string>();
  for (const m of user.memberships) {
    if (m.projectId && m.role !== "administrator" && ROLE_PROJECT_ACTIONS[m.role].includes(action)) ids.add(m.projectId);
  }
  return [...ids];
}
