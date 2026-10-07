import { auditActor, recordAudit, ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { discoverForms, getKoboClient, KoboError, logIngestion } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** "Refresh from KoBo": lists the assets visible to the token and upserts them as (unmapped) forms. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  const countryId = ctx.actor.countryId;
  const kobo = await getKoboClient(db, countryId);
  if (!kobo) throw new ServiceError("conflict", "The KoBo connector is not configured");
  try {
    const result = await discoverForms(db, kobo, countryId);
    await logIngestion(db, { countryId, source: "discovery", result: "success", details: result });
    await recordAudit(db, { actor: auditActor(user), countryId, action: "forms.discover", entityType: "kobo_connector", entityId: countryId, next: result, ip: ctx.ip, requestId });
    return json(result);
  } catch (err) {
    if (err instanceof KoboError) {
      await logIngestion(db, { countryId, source: "discovery", result: "failure", error: err.message, errorCode: err.code });
      return json({ error: { code: "kobo_error", message: err.message, details: { koboCode: err.code } } }, { status: 502 });
    }
    throw err;
  }
});
