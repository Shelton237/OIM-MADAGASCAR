import { z } from "zod";
import { ADMIN_LEVELS } from "@mdp/shared";
import { json, parseQuery, route } from "@mdp/db/http";
import { listUnitCodes } from "@mdp/ingestion";
import { begin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

const codesQuerySchema = z.object({ level: z.enum(ADMIN_LEVELS).optional() });

/**
 * Every unit that has a national code, as `{ items: [{ id, level, code, name, status, hasBoundary }] }`: lets the
 * console compare a boundary or site file with the reference before sending it. Any signed-in user.
 */
export const GET = route(async ({ req, db, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  const { level } = parseQuery(req, codesQuerySchema);
  return json({ items: await listUnitCodes(db, ctx.actor.countryId, level) });
});
