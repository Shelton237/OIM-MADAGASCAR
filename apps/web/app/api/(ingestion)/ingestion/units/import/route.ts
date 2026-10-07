import { importUnitsSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { importUnits } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Bulk import of the reference (R-GEO-1). Upserts on (level, nationalCode); returns `{ created, updated, aliasesAdded, errors[] }`. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await importUnits(db, ctx, await parseBody(req, importUnitsSchema)));
});
