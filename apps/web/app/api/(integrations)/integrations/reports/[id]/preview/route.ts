import { json, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, previewSection } from "@mdp/integrations";

/** Structured preview of one section (blocks, computed parts, figure series, running title, "n / total"). Never HTML. */
export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  const q = parseQuery(args.req, z.object({ section: z.string().min(1).max(100).optional() }));
  return json(await previewSection(args.db, report, q.section));
});
