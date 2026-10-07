import { json, route } from "@mdp/db/http";
import { siteKpis } from "@mdp/analytics";
import { parseSite } from "../../../../_lib/site";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { c, siteId, projectId, f } = await parseSite(req, db, params.id);
  return json(await siteKpis(c, projectId, siteId, f));
});
