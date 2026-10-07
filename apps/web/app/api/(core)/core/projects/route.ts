import { createProjectInputSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { createProject, listProjects } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Lists only the projects the caller may read. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json({ items: await listProjects(db, session.user) });
});

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createProjectInputSchema);
  return json(await createProject(db, contextFor(session, req, requestId), input), { status: 201 });
});
