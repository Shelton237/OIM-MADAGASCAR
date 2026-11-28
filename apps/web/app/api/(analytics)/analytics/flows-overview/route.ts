import { json, route } from "@mdp/db/http";
import { contractContext, filtersOf, flowsOverview } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/**
 * Overview of the flows of a project: totals, weekly entries and exits, transport modes and figures per monitoring
 * point, over `from` / `to` and optionally one point (`siteId`). `data:read` on the project.
 */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  // `contractContext` authorises the project for reading; a point of another project simply has no figure in this one.
  const c = await contractContext(db, user, projectId, q);
  return json(await flowsOverview(c, projectId, filtersOf(q)));
});
