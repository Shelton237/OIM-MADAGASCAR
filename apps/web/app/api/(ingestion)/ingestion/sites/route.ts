import { createSiteSchema, listSitesQuerySchema } from "@mdp/shared";
import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { createSite, listSites } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json(await listSites(db, ctx.actor.countryId, parseQuery(req, listSitesQuerySchema)));
});

/** Creates a monitoring site; its unit is found by point in polygon unless `unitId` is given (R-GEO-2). */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await createSite(db, ctx, await parseBody(req, createSiteSchema)), { status: 201 });
});
