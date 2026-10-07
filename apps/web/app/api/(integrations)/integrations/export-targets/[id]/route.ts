import { json, parseBody, route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction } from "../../_lib";

export const dynamic = "force-dynamic";
import { loadTarget, targetView, updateTarget } from "@mdp/integrations";
import { updateExportTargetSchema } from "@mdp/shared";


type P = { id: string };

export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json(targetView(await loadTarget(args.db, idParam.parse(args.params.id), user.countryId)));
});

export const PATCH = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json(await updateTarget(args.db, ctx, idParam.parse(args.params.id), await parseBody(args.req, updateExportTargetSchema)));
});
