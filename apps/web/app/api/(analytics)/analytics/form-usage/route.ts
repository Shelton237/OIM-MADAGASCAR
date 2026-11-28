import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { formUsage, localeOf } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/**
 * Where the data of a form are used: indicators of the project that read the form (`formId` = KoBo asset uid), the
 * record fields each one reads and the views that show it. `data:read` on the project, like the list of indicators.
 */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  if (!q.formId) throw new ServiceError("validation_failed", "formId is required");
  return json(await formUsage(db, user, needProject(q), q.formId, localeOf(q, user)));
});
