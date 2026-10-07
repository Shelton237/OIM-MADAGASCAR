import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { getForm, listVersionFields } from "@mdp/ingestion";
import { begin, canManageProject, id } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Fields and choices of the current version of the form (R-KB-2). Other versions: `versions/:versionId/fields`. */
export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const form = await getForm(db, ctx.actor.countryId, id(params.id));
  if (!form || !(await canManageProject(db, user, form.projectId))) throw new ServiceError("not_found", "Form not found");
  if (!form.currentVersionId) return json({ versionId: null, fields: [], choices: [] });
  return json({ versionId: form.currentVersionId, ...(await listVersionFields(db, ctx.actor.countryId, form.id, form.currentVersionId)) });
});
