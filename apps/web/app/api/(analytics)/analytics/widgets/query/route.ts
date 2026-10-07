import { widgetQuerySchema } from "@mdp/shared";
import { requireProject } from "@mdp/db";
import { json, parseBody, requireSession, route } from "@mdp/db/http";
import { evaluateWidget } from "@mdp/analytics";

export const dynamic = "force-dynamic";

/** Stateless evaluation of a widget given as configuration (any of the nine types). */
export const POST = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  const body = await parseBody(req, widgetQuerySchema);
  const project = await requireProject(db, session.user, body.projectId, "data:read");
  return json(await evaluateWidget({ db, countryId: project.countryId }, project.id, body.widget, body.globalFilters));
});
