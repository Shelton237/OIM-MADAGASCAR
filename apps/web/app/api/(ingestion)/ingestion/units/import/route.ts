import { z } from "zod";
import { importUnitsSchema } from "@mdp/shared";
import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { importUnits } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

const importQuerySchema = z.object({ dryRun: z.stringbool().optional() });

/**
 * Bulk import of the reference (R-GEO-1). Upserts on (level, nationalCode); returns
 * `{ created, updated, unchanged, aliasesAdded, errors[], dryRun }`. `?dryRun=true` applies the rows in a
 * transaction that is rolled back, so the console can show the exact outcome before the administrator confirms.
 */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  const { dryRun } = parseQuery(req, importQuerySchema);
  return json(await importUnits(db, ctx, await parseBody(req, importUnitsSchema), { dryRun: dryRun === true }));
});
