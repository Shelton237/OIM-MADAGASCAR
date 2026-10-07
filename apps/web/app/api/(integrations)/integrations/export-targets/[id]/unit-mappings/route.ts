import { json, parseBody, route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getUnitMappings, putUnitMappings } from "@mdp/integrations";
import { putUnitMappingsSchema } from "@mdp/shared";


type P = { id: string };

export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json({ unitMappings: await getUnitMappings(args.db, user.countryId, idParam.parse(args.params.id)) });
});

export const PUT = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "connector:manage");
  const body = await parseBody(args.req, putUnitMappingsSchema);
  return json({ unitMappings: await putUnitMappings(args.db, ctx, idParam.parse(args.params.id), body.unitMappings) });
});
