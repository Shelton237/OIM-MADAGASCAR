import { json, parseBody, route } from "@mdp/db/http";
import { authed, requireAdminAction } from "../../_lib";

export const dynamic = "force-dynamic";
import { getProvider, providerView, putProvider } from "@mdp/integrations";
import { aiProviderInputSchema } from "@mdp/shared";


export const GET = route(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "settings:manage");
  return json(providerView(await getProvider(args.db, user.countryId)));
});

export const PUT = route(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "settings:manage");
  return json(await putProvider(args.db, ctx, await parseBody(args.req, aiProviderInputSchema)));
});
