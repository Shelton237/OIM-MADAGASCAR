import { can, listRunsQuerySchema } from "@mdp/shared";
import { ServiceError } from "@mdp/db";
import { json, parseQuery, route } from "@mdp/db/http";
import { listRuns } from "@mdp/ingestion";
import { begin, projectRef, visibleProjects } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Ingestion journal (R-KB-6): date, form, result, error, retry count. `failuresOnly=true` for failures. */
export const GET = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const q = parseQuery(req, listRunsQuerySchema);
  const restrict = visibleProjects(user);
  if (q.projectId && restrict !== "all" && !can(user, "form:map", await projectRef(db, q.projectId))) throw new ServiceError("not_found", "Project not found");
  return json(await listRuns(db, ctx.actor.countryId, { ...q, restrictToProjects: restrict }));
});
