import { json, route } from "@mdp/db/http";
import { siteMeta } from "@mdp/analytics";
import { parseSite } from "../../../../_lib/site";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { c, siteId, projectId } = await parseSite(req, db, params.id);
  return json(await siteMeta(c, projectId, siteId));
});
