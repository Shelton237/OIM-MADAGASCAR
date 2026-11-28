import { json, route } from "@mdp/db/http";
import { contractContext, filtersOf, mapFlows } from "@mdp/analytics";
import { needProject, parseRead } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

/**
 * Origin-destination flows of the map (docs/api/analytics.md, GET /map/flows). The indicator is the one the project
 * configures for entries (`direction=in`) or exits (`direction=out`); the session must be allowed to read the project.
 */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  const c = await contractContext(db, user, projectId, q);
  return json(await mapFlows(c, projectId, filtersOf(q), { direction: q.direction ?? "in", level: q.level ?? "region", day: q.day, step: q.step ?? "day", transport: q.transport }));
});
