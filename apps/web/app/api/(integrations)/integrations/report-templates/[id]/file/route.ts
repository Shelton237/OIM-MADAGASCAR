import { route } from "@mdp/db/http";
import { authed, idParam, requireAdminAction, download } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getTemplateFile, MIME } from "@mdp/integrations";
import type { ReportFormat } from "@mdp/shared";


export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  requireAdminAction(user, "settings:manage");
  const t = await getTemplateFile(args.db, user.countryId, idParam.parse(args.params.id));
  return download(t.content, `${t.name}-v${t.version}.${t.format}`, MIME[t.format as ReportFormat]);
});
