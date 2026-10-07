import { normalisationConfigSchema, updateFormSchema } from "@mdp/shared";
import { ServiceError } from "@mdp/db";
import { json, parseBody, route } from "@mdp/db/http";
import { getForm, updateForm } from "@mdp/ingestion";
import { begin, canManageProject, id } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const form = await getForm(db, ctx.actor.countryId, id(params.id));
  if (!form || !(await canManageProject(db, user, form.projectId))) throw new ServiceError("not_found", "Form not found");
  return json(form);
});

/**
 * Maps the form to a project (needs `form:map` on the target and on the current project), sets the attachment policy
 * (R-KB-7) and the time / place / subject configuration. Audited.
 */
export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const body = await parseBody(req, updateFormSchema);
  const formId = id(params.id);
  const current = await getForm(db, ctx.actor.countryId, formId);
  if (!current) throw new ServiceError("not_found", "Form not found");
  const allowed = new Map<string, boolean>();
  for (const pid of [current.projectId, body.projectId ?? null]) if (pid) allowed.set(pid, await canManageProject(db, user, pid));
  const isAdmin = await canManageProject(db, user, null);
  if (current.projectId === null && !isAdmin) throw new ServiceError("forbidden", "Only an administrator can configure an unmapped form");
  const patch = { ...body, ...(body.normalisation ? { normalisation: normalisationConfigSchema.parse(body.normalisation) } : {}) };
  return json(
    await updateForm(db, ctx, formId, patch, (pid) => {
      if (pid !== null && !allowed.get(pid) && !isAdmin) throw new ServiceError("forbidden", "Not allowed on this project");
    }),
  );
});
