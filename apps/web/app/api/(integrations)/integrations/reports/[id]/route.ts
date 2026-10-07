import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { getReport, reportView, listRuns } from "@mdp/integrations";


async function load(args: { db: import("@mdp/db").Db; req: Request; requestId: string; params: { id: string } }, action: "project:read" | "report:draft") {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, action);
  return { user, ctx, report };
}

export const GET = route<{ id: string }>(async (args) => {
  const { report } = await load(args, "project:read");
  return json({ ...reportView(report), versions: await listRuns(args.db, report.id) });
});
