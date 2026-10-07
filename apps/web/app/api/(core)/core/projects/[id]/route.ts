import { uuidSchema } from "@mdp/shared";
import { json, requireSession, route } from "@mdp/db/http";
import { projectView, requireProject } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  const project = await requireProject(db, session.user, uuidSchema.parse(params.id));
  return json(projectView(project));
});
