import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getDistribution, getReport, putDistribution } from "@mdp/integrations";

type P = { id: string };

/** Schedule, trigger on publication, recipients and formats of a report, with what the platform can do (PDF, e-mail). */
export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  return json(await getDistribution(args.db, report));
});

/** Saves the distribution (report:publish). The body is validated by the service (distributionInputSchema). Audited. */
export const PUT = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:publish");
  const body = await parseBody(args.req, z.record(z.string(), z.unknown()));
  return json(await putDistribution(args.db, ctx, report, body));
});
