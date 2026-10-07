import { json, route } from "@mdp/db/http";
import { authed, requireAdminAction } from "../_lib";

export const dynamic = "force-dynamic";
import { listConnectorKinds } from "@mdp/integrations";


export const GET = route(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json({ items: listConnectorKinds() });
});
