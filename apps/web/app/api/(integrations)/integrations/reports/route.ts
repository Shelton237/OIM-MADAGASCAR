import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../_lib";

export const dynamic = "force-dynamic";
import { createReport, listReports } from "@mdp/integrations";
import { accessibleProjectIds, createReportInputSchema } from "@mdp/shared";


export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam.optional() }));
  if (q.projectId) await requireProject(args.db, user, q.projectId, "project:read");
  return json({ items: await listReports(args.db, user.countryId, accessibleProjectIds(user, "project:read"), q.projectId) });
});

export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  const body = await parseBody(args.req, createReportInputSchema);
  await requireProject(args.db, user, body.projectId, "report:draft");
  return json(await createReport(args.db, ctx, body), { status: 201 });
});
