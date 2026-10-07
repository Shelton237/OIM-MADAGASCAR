import { updateConnectorSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { getConnectorView, updateConnector } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Connector status. The token is never returned, only its last four characters. */
export const GET = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await getConnectorView(db, ctx.actor.countryId));
});

/** Any subset of baseUrl, token (write-only), catchUpIntervalMin, alertAfterFailures, alertRecipients. Audited. */
export const PUT = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await updateConnector(db, ctx, await parseBody(req, updateConnectorSchema)));
});
