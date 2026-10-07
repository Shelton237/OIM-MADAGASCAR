import { listQuarantineQuerySchema } from "@mdp/shared";
import { json, parseQuery, route } from "@mdp/db/http";
import { listQuarantine } from "@mdp/ingestion";
import { begin, visibleProjects } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Unresolved place labels with occurrences and suggested units (R-GEO-3). Scoped to the caller's projects. */
export const GET = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const q = parseQuery(req, listQuarantineQuerySchema);
  return json(await listQuarantine(db, ctx.actor.countryId, { ...q, restrictToProjects: visibleProjects(user) }));
});
