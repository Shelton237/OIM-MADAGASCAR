import { json, route } from "@mdp/db/http";
import { listSitePresets } from "@mdp/ingestion";
import { begin } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Site sets bundled with the platform: `{ items: [{ key, label: { fr, en }, sites }] }` (any signed-in user). */
export const GET = route(async ({ req, db, requestId }) => {
  await begin(req, db, requestId);
  return json({ items: listSitePresets() });
});
