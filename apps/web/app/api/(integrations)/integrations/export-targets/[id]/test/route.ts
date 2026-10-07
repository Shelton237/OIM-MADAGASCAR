import { json, route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction } from "../../../_lib";

export const dynamic = "force-dynamic";
import { testTargetConnection } from "@mdp/integrations";


export const POST = route<{ id: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json(await testTargetConnection(args.db, ctx, idParam.parse(args.params.id)));
});
