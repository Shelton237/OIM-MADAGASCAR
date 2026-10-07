import { runCatchUpSchema } from "@mdp/shared";
import { auditActor, recordAudit } from "@mdp/db";
import { json, parseOptionalBody, route } from "@mdp/db/http";
import { defaultSender, enqueueCatchUp } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** "Run catch-up now" for every mapped form. Queued. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  const { mode } = await parseOptionalBody(req, runCatchUpSchema);
  const jobId = await enqueueCatchUp(await defaultSender(), { countryId: ctx.actor.countryId, mode, requestedBy: user.id });
  await recordAudit(db, { actor: auditActor(user), countryId: ctx.actor.countryId, action: "catchup.run", entityType: "kobo_connector", entityId: ctx.actor.countryId, next: { mode }, ip: ctx.ip, requestId });
  return json({ queued: jobId !== null, jobId }, { status: 202 });
});
