import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../_lib";

export const dynamic = "force-dynamic";
import { createFeedToken, listFeedTokens } from "@mdp/integrations";
import { createFeedTokenSchema } from "@mdp/shared";

/** Partner tokens of the validated data feed: administrators and project managers (`project:update`). */

export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam }));
  await requireProject(args.db, user, q.projectId, "project:update");
  return json({ items: await listFeedTokens(args.db, user.countryId, q.projectId) });
});

/** Creates a token. The clear token is in the answer once and is never shown again. */
export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  const body = await parseBody(args.req, createFeedTokenSchema);
  await requireProject(args.db, user, body.projectId, "project:update");
  return json(await createFeedToken(args.db, ctx, body), { status: 201 });
});
