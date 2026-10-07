/** Platform roles (SRS section 3). The enumerator role is not authenticated and is not modelled here. */
export const ROLES = ["country_analyst", "hq_reviewer", "project_manager", "administrator"] as const;
export type Role = (typeof ROLES)[number];

/** Roles that are granted per project. */
export const PROJECT_ROLES = ["country_analyst", "hq_reviewer", "project_manager"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isProjectRole(value: unknown): value is ProjectRole {
  return typeof value === "string" && (PROJECT_ROLES as readonly string[]).includes(value);
}

export const USER_STATUSES = ["active", "disabled"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];
