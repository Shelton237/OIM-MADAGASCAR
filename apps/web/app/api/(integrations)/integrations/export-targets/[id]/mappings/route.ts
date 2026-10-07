import { json, parseBody, route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getMappings, putMappings } from "@mdp/integrations";
import { putMappingsSchema } from "@mdp/shared";


type P = { id: string };

export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json({ mappings: await getMappings(args.db, { actor: user }, idParam.parse(args.params.id)) });
});

/** Replaces the whole mapping configuration (R-IO-5); previous and new values are audited. */
export const PUT = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "connector:manage");
  const body = await parseBody(args.req, putMappingsSchema);
  return json({ mappings: await putMappings(args.db, ctx, idParam.parse(args.params.id), body.mappings) });
});
