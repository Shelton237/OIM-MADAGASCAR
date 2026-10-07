import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { getJob, jobView } from "@mdp/integrations";

async function loadJob(args: { db: import("@mdp/db").Db; req: Request; requestId: string; params: { id: string } }) {
  const { user, ctx } = await authed(args);
  const job = await getJob(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, job.projectId, "export:run");
  return { user, ctx, job };
}

export const GET = route<{ id: string }>(async (args) => {
  const { job } = await loadJob(args);
  return json(jobView(job));
});
