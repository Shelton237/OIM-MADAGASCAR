import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { fieldCatalog, getForm } from "@mdp/ingestion";
import { begin, canManageProject, id } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Fields merged across versions, keyed by path, with type conflicts flagged (R-KB-4). */
export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const form = await getForm(db, ctx.actor.countryId, id(params.id));
  if (!form || !(await canManageProject(db, user, form.projectId))) throw new ServiceError("not_found", "Form not found");
  return json({ items: await fieldCatalog(db, ctx.actor.countryId, form.id) });
});
