import { updateUnitSchema } from "@mdp/shared";
import { ServiceError } from "@mdp/db";
import { json, parseBody, route } from "@mdp/db/http";
import { getUnit, updateUnit } from "@mdp/ingestion";
import { begin, id, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  const unit = await getUnit(db, ctx.actor.countryId, id(params.id));
  if (!unit) throw new ServiceError("not_found", "Unit not found");
  return json(unit);
});

export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await updateUnit(db, ctx, id(params.id), await parseBody(req, updateUnitSchema)));
});
