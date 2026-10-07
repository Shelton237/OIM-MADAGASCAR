import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, requestDrafts } from "@mdp/integrations";
import { aiDraftRequestSchema } from "@mdp/shared";


export const POST = route<{ id: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseBody(args.req, aiDraftRequestSchema);
  return json(await requestDrafts(args.db, ctx, report.id, { sections: body.sections }), { status: 201 });
});
