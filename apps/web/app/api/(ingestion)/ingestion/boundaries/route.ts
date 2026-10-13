import { z } from "zod";
import { importBoundariesSchema } from "@mdp/shared";
import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { importBoundaries, listBoundarySets } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../_lib/guards";

export const dynamic = "force-dynamic";

const importQuerySchema = z.object({ appendTo: z.uuid().optional() });

/** Boundary sets with source and vintage (R-GEO-4). */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json({ items: await listBoundarySets(db, ctx.actor.countryId) });
});

/**
 * Imports GeoJSON features and attaches them to units by national code; sites are re-attached by point in polygon.
 * `?appendTo=<boundarySetId>` adds one more chunk of a large file to the set created by the first request.
 */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  const { appendTo } = parseQuery(req, importQuerySchema);
  return json(await importBoundaries(db, ctx, await parseBody(req, importBoundariesSchema), appendTo ? { appendTo } : {}), { status: 201 });
});
