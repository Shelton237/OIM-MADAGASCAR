import { importSitesSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { importSites } from "@mdp/ingestion";
import { begin, requireConnectorAdmin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/**
 * Bulk import of monitoring sites (R-GEO-2): `{ rows }` (matched on code, aliases completed) or `{ preset }` (a set
 * bundled with the platform, see `GET /sites/presets`). Returns `{ created, updated, aliasesAdded, preset }`.
 */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  return json(await importSites(db, ctx, await parseBody(req, importSitesSchema)));
});
