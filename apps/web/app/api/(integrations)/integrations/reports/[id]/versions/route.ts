import { json, parseOptionalBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, listRuns, requestRun } from "@mdp/integrations";
import { generateRunInputSchema } from "@mdp/shared";


type P = { id: string };

export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  return json({ items: await listRuns(args.db, report.id) });
});

/** Queues a new version (asynchronous, 202). The worker generates the file; poll GET .../versions. */
export const POST = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseOptionalBody(args.req, generateRunInputSchema);
  return json(await requestRun(args.db, ctx, report.id, body), { status: 202 });
});
