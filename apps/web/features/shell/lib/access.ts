import { accessibleProjectIds, can, isGlobalAction, type Action, type AuthUser, type ProjectAction } from "@mdp/shared";

/**
 * Interface hint: does the user hold `action` globally (global actions) or on at least one project (project actions)?
 * Used to decide which entries to show. The API still checks the exact project on every request (R-NF-11).
 */
export function canAny(user: AuthUser, action: Action): boolean {
  if (isGlobalAction(action)) return can(user, action);
  const ids = accessibleProjectIds(user, action as ProjectAction);
  return ids === "all" || ids.length > 0;
}

/** True when the user holds at least one of the actions (see canAny). */
export function canAnyOf(user: AuthUser, actions: readonly Action[]): boolean {
  return actions.some((a) => canAny(user, a));
}
