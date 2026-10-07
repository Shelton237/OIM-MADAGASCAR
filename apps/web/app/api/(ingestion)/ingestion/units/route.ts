import { createUnitSchema, listUnitsQuerySchema } from "@mdp/shared";
import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { createUnit, listUnits } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Administrative units (region, district, commune) with codes and name variants. Any signed-in user. */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json(await listUnits(db, ctx.actor.countryId, parseQuery(req, listUnitsQuerySchema)));
});

export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await createUnit(db, ctx, await parseBody(req, createUnitSchema)), { status: 201 });
});
