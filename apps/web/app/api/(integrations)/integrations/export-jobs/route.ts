import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam, limitOf } from "../_lib";

export const dynamic = "force-dynamic";
import { createExportJob, listJobs } from "@mdp/integrations";
import { accessibleProjectIds, createExportJobSchema } from "@mdp/shared";


export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ targetId: idParam.optional(), projectId: idParam.optional() }));
  const ids = accessibleProjectIds(user, "export:run");
  if (q.projectId) await requireProject(args.db, user, q.projectId, "export:run");
  const projectIds = q.projectId ? [q.projectId] : ids;
  return json({ items: await listJobs(args.db, user.countryId, { targetId: q.targetId, projectIds, ...limitOf(args.req) }) });
});

/** Manual or dry-run export. Needs export:run on the project; states outside the exportable list answer 422 state_not_exportable. */
export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  const body = await parseBody(args.req, createExportJobSchema);
  await requireProject(args.db, user, body.projectId, "export:run");
  const { job, duplicateOf } = await createExportJob(args.db, ctx, body);
  return json({ ...job, duplicateOf }, { status: duplicateOf ? 200 : 202 });
});
