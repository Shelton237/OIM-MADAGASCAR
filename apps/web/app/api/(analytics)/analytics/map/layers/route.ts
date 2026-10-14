import { json, route } from "@mdp/db/http";
import { listIndicators, listReadableIndicators, mapLayers, localeOf, sitePagesConfig } from "@mdp/analytics";
import { parseRead } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Thematic layers (R-MP-7), restricted to the projects the user may read. Array response. */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const list = q.projectId ? await listIndicators(db, user, q.projectId) : await listReadableIndicators(db, user);
  // Entries / exits indicators of the project (monitoring point configuration) are marked as flows towards / away from the points.
  const pages = q.projectId ? await sitePagesConfig(db, q.projectId) : null;
  return json(await mapLayers(list, localeOf(q, user), pages ? { in: pages.entries, out: pages.exits } : null));
});
