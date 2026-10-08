import { json, route } from "@mdp/db/http";
import { runQuery } from "@mdp/analytics";
import { parseWithIndicator } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { c, ind, f, q } = await parseWithIndicator(req, db);
  return json(await runQuery(c, ind, f, q.groupBy, q.level, q.compareDays));
});
