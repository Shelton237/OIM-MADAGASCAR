import { json, route } from "@mdp/db/http";
import { authed, requireAdminAction } from "../../../_lib";

export const dynamic = "force-dynamic";
import { testProvider } from "@mdp/integrations";

/**
 * "Tester la connexion": a tiny synthetic request (no project data) to the saved provider, through the same client and
 * structured output as the drafts. `{ ok, latencyMs, model, error?, message?, structured? }`; audited; never returns the key.
 */
export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "settings:manage");
  return json(await testProvider(args.db, ctx));
});
