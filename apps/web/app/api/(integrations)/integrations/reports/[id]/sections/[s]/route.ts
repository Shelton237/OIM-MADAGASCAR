import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, MAX_MANUAL_CHARS, saveManualSection } from "@mdp/integrations";

/** Text written by a person for a section "to be written". */
export const PUT = route<{ id: string; s: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseBody(args.req, z.object({ body: z.string().max(MAX_MANUAL_CHARS) }));
  return json(await saveManualSection(args.db, ctx, report, z.string().min(1).max(100).parse(args.params.s), body.body));
});
