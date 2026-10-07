import { json, route } from "@mdp/db/http";
import { testConnection } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await testConnection(db, ctx.actor.countryId));
});
