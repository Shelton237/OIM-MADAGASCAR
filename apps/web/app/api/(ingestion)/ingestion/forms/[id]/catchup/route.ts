import { runCatchUpSchema } from "@mdp/shared";
import { ServiceError, auditActor, recordAudit } from "@mdp/db";
import { json, parseOptionalBody, route } from "@mdp/db/http";
import { defaultSender, enqueueCatchUp, getForm } from "@mdp/ingestion";
import { begin, id, requireFormAccess } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** "Run catch-up now" for one form. Queued; the result appears in the journal. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const form = await getForm(db, ctx.actor.countryId, id(params.id));
  if (!form) throw new ServiceError("not_found", "Form not found");
  await requireFormAccess(db, user, form.projectId);
  const { mode } = await parseOptionalBody(req, runCatchUpSchema);
  const jobId = await enqueueCatchUp(await defaultSender(), { countryId: ctx.actor.countryId, formId: form.id, mode, requestedBy: user.id });
  await recordAudit(db, { actor: auditActor(user), countryId: ctx.actor.countryId, projectId: form.projectId, action: "catchup.run", entityType: "form", entityId: form.id, next: { mode }, ip: ctx.ip, requestId });
  return json({ queued: jobId !== null, jobId }, { status: 202 });
});
