import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, previewPayload } from "@mdp/integrations";


/** "Voir ce qui sera envoye": the exact payload, without sending or logging anything. */
export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const sections = new URL(args.req.url).searchParams.get("sections");
  return json(await previewPayload(args.db, report, sections ? sections.split(",").filter(Boolean) : undefined));
});
