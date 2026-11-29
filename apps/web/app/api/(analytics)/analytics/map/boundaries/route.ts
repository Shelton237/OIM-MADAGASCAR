import { json, requireSession, route } from "@mdp/db/http";
import { boundaryMeta } from "@mdp/analytics";

export const dynamic = "force-dynamic";

/**
 * Imported administrative boundaries of the user's country (R-GEO-4, R-MP-1): source, vintage, licence of the current
 * boundary set and the levels that have polygons. `{ available: false }` when nothing was imported (the map then
 * shows its demonstration outlines, marked as such).
 */
export const GET = route(async ({ req, db }) => {
  const { user } = await requireSession(req, db);
  const meta = await boundaryMeta(db, user.countryId);
  return json(meta ? { available: true, ...meta } : { available: false });
});
