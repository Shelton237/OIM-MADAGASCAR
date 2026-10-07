import { json, route } from "@mdp/db/http";
import { mapChoropleth, todayInZone } from "@mdp/analytics";
import { parseWithIndicator } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { c, ind, f, q } = await parseWithIndicator(req, db);
  return json(await mapChoropleth(c, ind, f, q.day ?? q.to ?? todayInZone(), q.step ?? "day", q.level ?? "district"));
});
