import { listFormsQuerySchema } from "@mdp/shared";
import { json, parseQuery, route } from "@mdp/db/http";
import { listForms } from "@mdp/ingestion";
import { begin, visibleProjects } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Forms with versions and mapping. Administrators see all; project managers the forms of their projects. */
export const GET = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const q = parseQuery(req, listFormsQuerySchema);
  const items = await listForms(db, ctx.actor.countryId, { ...q, restrictToProjects: visibleProjects(user) });
  return json({ items });
});
