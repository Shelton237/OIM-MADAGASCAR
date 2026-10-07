import { json, route } from "@mdp/db/http";
import { removeUnitAlias } from "@mdp/ingestion";
import { begin, id, requireConnectorAdmin } from "../../../../../_lib/guards";

export const dynamic = "force-dynamic";

export const DELETE = route<{ id: string; aliasId: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  await removeUnitAlias(db, ctx, id(params.id), id(params.aliasId));
  return json({ ok: true });
});
