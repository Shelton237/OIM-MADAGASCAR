import { json, route } from "@mdp/db/http";
import { listIndicators, listReadableIndicators, mapLayers, localeOf } from "@mdp/analytics";
import { parseRead } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Thematic layers (R-MP-7), restricted to the projects the user may read. Array response. */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const list = q.projectId ? await listIndicators(db, user, q.projectId) : await listReadableIndicators(db, user);
  return json(await mapLayers(list, localeOf(q, user)));
});
