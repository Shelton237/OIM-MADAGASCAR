import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { getFormRow, getKoboClient, KoboError, logIngestion, syncFormSchema } from "@mdp/ingestion";
import { begin, id, requireFormAccess } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Re-reads the form definition from KoBo; records a new version when the deployed version changed (R-KB-4). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const row = await getFormRow(db, ctx.actor.countryId, id(params.id));
  if (!row) throw new ServiceError("not_found", "Form not found");
  await requireFormAccess(db, user, row.projectId);
  const kobo = await getKoboClient(db, ctx.actor.countryId);
  if (!kobo) throw new ServiceError("conflict", "The KoBo connector is not configured");
  try {
    const r = await syncFormSchema(db, kobo, row);
    await logIngestion(db, { countryId: ctx.actor.countryId, formId: row.id, source: "schema_sync", result: "success", details: { versionNumber: r.versionNumber, created: r.created } });
    return json(r);
  } catch (err) {
    if (err instanceof KoboError) {
      await logIngestion(db, { countryId: ctx.actor.countryId, formId: row.id, source: "schema_sync", result: "failure", error: err.message, errorCode: err.code });
      return json({ error: { code: "kobo_error", message: err.message, details: { koboCode: err.code } } }, { status: 502 });
    }
    throw err;
  }
});
