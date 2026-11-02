import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam, limitOf } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getFeedToken, listFeedAccesses } from "@mdp/integrations";

/** Last accesses of a token (collection, period, rows, duration, status). */
export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  const id = idParam.parse(args.params.id);
  const token = await getFeedToken(args.db, user.countryId, id);
  await requireProject(args.db, user, token.projectId, "project:update");
  return json({ items: await listFeedAccesses(args.db, user.countryId, id, limitOf(args.req, 200, 50).limit) });
});
