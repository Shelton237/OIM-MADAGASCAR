import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { getFeedToken, revokeFeedToken, tokenView } from "@mdp/integrations";

export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  const token = await getFeedToken(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, token.projectId, "project:update");
  return json(tokenView(token));
});

/** Revokes a token (idempotent). A revoked token answers 401 at once; the journal is kept. */
export const DELETE = route<{ id: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const id = idParam.parse(args.params.id);
  const token = await getFeedToken(args.db, user.countryId, id);
  await requireProject(args.db, user, token.projectId, "project:update");
  return json(await revokeFeedToken(args.db, ctx, id));
});
