import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { getForm, listVersionFields } from "@mdp/ingestion";
import { begin, canManageProject, id } from "../../../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Fields and choices of one version of a form. */
export const GET = route<{ id: string; versionId: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const form = await getForm(db, ctx.actor.countryId, id(params.id));
  if (!form || !(await canManageProject(db, user, form.projectId))) throw new ServiceError("not_found", "Form not found");
  return json(await listVersionFields(db, ctx.actor.countryId, form.id, id(params.versionId)));
});
