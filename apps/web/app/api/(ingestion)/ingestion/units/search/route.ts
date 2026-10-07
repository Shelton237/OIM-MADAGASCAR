import { unitSearchQuerySchema } from "@mdp/shared";
import { json, parseQuery, route } from "@mdp/db/http";
import { rankUnits } from "@mdp/ingestion";
import { begin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Fuzzy search (accents, case, variants) for the mapping pickers. Returns `{ items: [{ id, level, name, parentName, score, ... }] }`. */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  const q = parseQuery(req, unitSearchQuerySchema);
  return json({ items: await rankUnits(db, ctx.actor.countryId, q.q, { ...(q.level ? { level: q.level } : {}), limit: q.limit, minScore: 0.2 }) });
});
