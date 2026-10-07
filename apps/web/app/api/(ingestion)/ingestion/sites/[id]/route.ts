import { updateSiteSchema } from "@mdp/shared";
import { ServiceError } from "@mdp/db";
import { json, parseBody, route } from "@mdp/db/http";
import { getSite, updateSite } from "@mdp/ingestion";
import { begin, id, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  const site = await getSite(db, ctx.actor.countryId, id(params.id));
  if (!site) throw new ServiceError("not_found", "Site not found");
  return json(site);
});

export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await updateSite(db, ctx, id(params.id), await parseBody(req, updateSiteSchema)));
});
