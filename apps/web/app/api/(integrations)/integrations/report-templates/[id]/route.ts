import { json, parseBody, route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction } from "../../_lib";

export const dynamic = "force-dynamic";
import { getTemplate, templateView, updateTemplate } from "@mdp/integrations";
import { updateTemplateInputSchema } from "@mdp/shared";


type P = { id: string };

export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "settings:manage");
  return json(templateView(await getTemplate(args.db, user.countryId, idParam.parse(args.params.id))));
});

export const PATCH = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "settings:manage");
  const body = await parseBody(args.req, updateTemplateInputSchema);
  return json(await updateTemplate(args.db, ctx, idParam.parse(args.params.id), body));
});
