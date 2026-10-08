import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { clientSections, getReport } from "@mdp/integrations";

/** Sections derived from the template fields, in the shape of the Reports screen (key, title, kind, hasData, aiDraftStatus). */
export const GET = route<{ id: string }>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  return json({ items: await clientSections(args.db, report) });
});
