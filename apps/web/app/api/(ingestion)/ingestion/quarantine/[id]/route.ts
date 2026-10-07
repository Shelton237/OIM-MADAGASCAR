import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { getQuarantine } from "@mdp/ingestion";
import { begin, id, visibleProjects } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const entry = await getQuarantine(db, ctx.actor.countryId, id(params.id));
  const scope = visibleProjects(user);
  if (!entry || (scope !== "all" && !entry.projectIds.some((p) => scope.includes(p)))) throw new ServiceError("not_found", "Quarantine entry not found");
  return json(entry);
});
