import { periodsQuerySchema } from "@mdp/shared";
import { listProjectRounds } from "@mdp/db";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Rounds of a project from its settings (`settings.rounds`); 404 for projects the caller cannot read. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  const { projectId } = parseQuery(req, periodsQuerySchema);
  return json({ items: await listProjectRounds(db, session.user, projectId) });
});
