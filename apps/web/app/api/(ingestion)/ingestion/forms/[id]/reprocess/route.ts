import { ServiceError, auditActor, recordAudit } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { defaultSender, enqueueReprocess, getFormRow } from "@mdp/ingestion";
import { begin, id, requireFormAccess } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Re-normalises every stored submission of the form from its raw payload. Queued. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const row = await getFormRow(db, ctx.actor.countryId, id(params.id));
  if (!row) throw new ServiceError("not_found", "Form not found");
  await requireFormAccess(db, user, row.projectId);
  const jobId = await enqueueReprocess(await defaultSender(), { countryId: ctx.actor.countryId, formId: row.id });
  await recordAudit(db, { actor: auditActor(user), countryId: ctx.actor.countryId, projectId: row.projectId, action: "form.reprocess", entityType: "form", entityId: row.id, ip: ctx.ip, requestId });
  return json({ queued: jobId !== null, jobId }, { status: 202 });
});
