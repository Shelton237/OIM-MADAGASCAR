import { json, route } from "@mdp/db/http";
import { contractContext, siteList } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Sites of the project, for the site pickers of the follow-up screens. */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  return json(await siteList(await contractContext(db, user, projectId, q), projectId));
});
