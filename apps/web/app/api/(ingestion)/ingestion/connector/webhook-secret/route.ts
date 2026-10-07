import { json, route } from "@mdp/db/http";
import { rotateWebhookSecret } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Generates a new webhook secret, returned once; only a hash is kept. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await rotateWebhookSecret(db, ctx), { status: 201 });
});
