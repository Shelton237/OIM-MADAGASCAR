"use client";

import { can, type Action } from "@mdp/shared";
import { useSession } from "../auth/SessionProvider";
import { useProjectContext } from "./ProjectContext";

/**
 * Interface hint: may the user perform `action` on the project? Hides or disables controls only;
 * the API repeats the check for every request (R-NF-11).
 */
export function useProjectCan(action: Action, projectId: string | null | undefined): boolean {
  const { user } = useSession();
  const { projects } = useProjectContext();
  const project = projects.find((p) => p.id === projectId);
  return can(user, action, project ? { id: project.id, countryId: project.countryId } : null);
}
