import { json, route } from "@mdp/db/http";
import { geoCoverage } from "@mdp/ingestion";
import { begin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Completeness of the reference: units per level, units without boundary, sites without unit or coordinates. Any signed-in user. */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json(await geoCoverage(db, ctx.actor.countryId));
});
