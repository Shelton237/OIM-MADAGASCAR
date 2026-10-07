import { json, route } from "@mdp/db/http";
import { siteProfile } from "@mdp/analytics";
import { parseSite } from "../../../../_lib/site";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { c, siteId, projectId, f } = await parseSite(req, db, params.id);
  return json(await siteProfile(c, projectId, siteId, f));
});
