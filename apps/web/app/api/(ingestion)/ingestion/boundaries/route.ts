import { importBoundariesSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { importBoundaries, listBoundarySets } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/** Boundary sets with source and vintage (R-GEO-4). */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json({ items: await listBoundarySets(db, ctx.actor.countryId) });
});

/** Imports GeoJSON features and attaches them to units by national code; sites are re-attached by point in polygon. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await importBoundaries(db, ctx, await parseBody(req, importBoundariesSchema)), { status: 201 });
});
