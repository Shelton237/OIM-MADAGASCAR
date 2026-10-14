import { json, parseOptionalBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { reportPeriodSchema } from "@mdp/shared";
import { z } from "zod";
import { authed, idParam, limitOf } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, listDeliveries, requestDelivery } from "@mdp/integrations";

type P = { id: string };

/** History of the e-mails of a report: trigger, period, recipients, status and reason, files sent. */
export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  return json({ items: await listDeliveries(args.db, report.id, limitOf(args.req).limit) });
});

/** "Send now" (report:publish): the report period (or `period`), the saved recipients and formats. 202, the worker sends. */
export const POST = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:publish");
  const body = await parseOptionalBody(args.req, z.object({ period: reportPeriodSchema.optional() }).strict());
  return json(await requestDelivery(args.db, ctx, report, { period: body.period }), { status: 202 });
});
