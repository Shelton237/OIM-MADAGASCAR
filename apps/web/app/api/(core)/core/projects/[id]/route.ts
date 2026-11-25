import { updateProjectInputSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { projectView, requireProject, updateProject } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  const project = await requireProject(db, session.user, uuidSchema.parse(params.id));
  return json(projectView(project));
});

/** Renames, describes, archives ("archived") or restores ("active") a project. There is no DELETE: nothing is erased. */
export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const patch = await parseBody(req, updateProjectInputSchema);
  return json(await updateProject(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), patch));
});
