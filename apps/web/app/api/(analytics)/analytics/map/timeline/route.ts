import { json, route } from "@mdp/db/http";
import { mapTimeline } from "@mdp/analytics";
import { parseWithIndicator } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { c, ind, f } = await parseWithIndicator(req, db);
  return json(await mapTimeline(c, ind, f));
});
