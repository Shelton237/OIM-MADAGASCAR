import { json, route } from "@mdp/db/http";
import { shareTable, sitePagesConfig } from "@mdp/analytics";
import { parseSite } from "../../../../_lib/site";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { c, siteId, projectId, f } = await parseSite(req, db, params.id);
  const cfg = await sitePagesConfig(db, projectId);
  return json(await shareTable(c, projectId, siteId, cfg?.destination, f, "destination"));
});
