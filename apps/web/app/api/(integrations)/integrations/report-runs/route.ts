import { json, route } from "@mdp/db/http";
import { authorNames, clientRunView, listAllRuns } from "@mdp/integrations";
import { accessibleProjectIds } from "@mdp/shared";
import { authed, limitOf } from "../_lib";

export const dynamic = "force-dynamic";

/**
 * Versions of every report, all projects together, most recent first. Limited to the projects whose data the caller may
 * read (`data:read`, the right the download route asks for), so every listed file can be downloaded by who sees it.
 */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const { items, total } = await listAllRuns(args.db, user.countryId, accessibleProjectIds(user, "data:read"), limitOf(args.req));
  const authors = await authorNames(args.db, items.map((i) => i.run.requestedBy));
  return json({
    items: items.map((i) => ({ ...clientRunView(i.run, i.templateName, authors), reportTitle: i.reportTitle, projectId: i.projectId, projectName: i.projectName })),
    total,
  });
});
